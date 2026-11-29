import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

// company-files-export — SOMENTE LEITURA.
//
// Exporta para o App Jurídico do Portal BDT os documentos da empresa
// (tabela company_files: CNDs, fiscais, laudos, outros) com uma URL assinada
// curta para o Portal copiar o arquivo. O Jurídico guarda a cópia com SHA-256
// e mantém o histórico (aqui, trocar o arquivo apaga o antigo).
//
// Segurança:
//   • verify_jwt=false + gate por header x-import-token (o mesmo bridge dos
//     outros *-export). SEM fallback: sem o secret, 503.
//   • Não escreve nada. O chamador só escolhe QUAIS CNPJs (filtro), nunca a
//     tabela, o bucket ou o caminho.
//   • Quem consome é a Edge Function jur-docs-empresa-sync do Portal, que exige
//     sessão com concessão no App Jurídico.
//
// Corpo (POST): { cnpjs?: string[] }  — só dígitos; vazio = todas as empresas.
// Resposta: { empresas: [{ cnpj, apelido, razao_social }], arquivos: [...] }

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-import-token",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

const EXPECTED_TOKEN = Deno.env.get("IMPORT_TOKEN");
const BUCKET = "admission-docs";
const VALIDADE_URL_S = 600;

function tokenConfere(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
const digitos = (s: string | null | undefined) => (s ?? "").replace(/\D/g, "");

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "Método não permitido" }, 405);
  if (!EXPECTED_TOKEN) return json({ error: "IMPORT_TOKEN não configurado neste projeto." }, 503);
  if (!tokenConfere(req.headers.get("x-import-token") ?? "", EXPECTED_TOKEN)) return json({ error: "Não autorizado" }, 401);

  const body = (await req.json().catch(() => ({}))) as { cnpjs?: unknown };
  const filtro = Array.isArray(body.cnpjs)
    ? (body.cnpjs as unknown[]).map((c) => digitos(String(c))).filter((c) => /^\d{14}$/.test(c)).slice(0, 200)
    : [];

  const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
    auth: { autoRefreshToken: false, persistSession: false },
  });

  const { data: comps, error: e1 } = await admin.from("companies").select("apelido, cnpj, razao_social");
  if (e1) return json({ error: "Falha ao ler empresas." }, 500);
  const empresas = (comps ?? [])
    .map((c) => ({ apelido: c.apelido as string, razao_social: c.razao_social as string | null, cnpj: digitos(c.cnpj as string) }))
    .filter((c) => c.cnpj.length === 14 && (filtro.length === 0 || filtro.includes(c.cnpj)));
  if (empresas.length === 0) return json({ empresas: [], arquivos: [] });
  const porApelido = new Map(empresas.map((c) => [c.apelido, c.cnpj]));

  const { data: files, error: e2 } = await admin.from("company_files")
    .select("id, name, category, empresa, expires_at, no_expiry, file_name, file_path, created_at")
    .in("empresa", [...porApelido.keys()]);
  if (e2) return json({ error: "Falha ao ler documentos." }, 500);

  const arquivos = [];
  for (const f of files ?? []) {
    let url: string | null = null;
    if (f.file_path) {
      const { data: s } = await admin.storage.from(BUCKET).createSignedUrl(f.file_path as string, VALIDADE_URL_S);
      url = s?.signedUrl ?? null;
    }
    arquivos.push({
      id: f.id, nome: f.name, categoria: f.category, empresa: f.empresa, cnpj: porApelido.get(f.empresa as string) ?? null,
      validade: f.expires_at, nao_expira: f.no_expiry === true, arquivo: f.file_name, caminho: f.file_path,
      criado_em: f.created_at, url,
    });
  }
  return json({ empresas, arquivos, gerado_em: new Date().toISOString() });
});
