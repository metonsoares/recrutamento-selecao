// Banco e Storage do RH simulados. Estado em globalThis.__rhMock:
//   { employee_files: [], applications: [], companies: [], objetos: Map, falhaBanco, falhaStorage, baixados: [] }
const st = () => globalThis.__rhMock

export async function createSupabaseServiceClient() {
  return {
    from(tabela) {
      let linhas = [...(st()[tabela] ?? [])]
      const resposta = (data) => (st().falhaBanco ? { data: null, error: { message: 'simulada' } } : { data, error: null })
      const api = {
        select: () => api,
        eq(c, v) { linhas = linhas.filter(l => l[c] === v); return api },
        maybeSingle: async () => resposta(linhas[0] ?? null),
        then: (ok, falha) => Promise.resolve(resposta(linhas)).then(ok, falha),
      }
      return api
    },
    storage: {
      from: (bucket) => ({
        async download(caminho) {
          st().baixados.push(`${bucket}/${caminho}`)
          if (st().falhaStorage) return { data: null, error: { message: 'gateway', status: 502 } }
          const b = st().objetos.get(caminho)
          return b ? { data: new Blob([b]), error: null } : { data: null, error: { message: 'Object not found', status: 404 } }
        },
      }),
    },
  }
}
