import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // OCR da ponte do ChatGPT (src/lib/mcp-rh/ocr.ts): o tesseract.js sobe um
  // worker_thread a partir dos próprios arquivos — não pode ser empacotado.
  serverExternalPackages: ['tesseract.js'],
  // O rastreio de arquivos da Vercel não segue o require('..') do worker do
  // tesseract.js ("Cannot find module '..'"): leva o pacote e as dependências inteiros.
  outputFileTracingIncludes: {
    '/api/mcp/rh': [
      './node_modules/tesseract.js/**/*',
      './node_modules/tesseract.js-core/**/*',
      './node_modules/bmp-js/**/*',
      './node_modules/idb-keyval/**/*',
      './node_modules/is-electron/**/*',
      './node_modules/is-url/**/*',
      './node_modules/node-fetch/**/*',
      './node_modules/whatwg-url/**/*',
      './node_modules/tr46/**/*',
      './node_modules/webidl-conversions/**/*',
      './node_modules/regenerator-runtime/**/*',
      './node_modules/wasm-feature-detect/**/*',
      './node_modules/zlibjs/**/*',
    ],
  },
  images: {
    remotePatterns: [
      {
        protocol: 'https',
        hostname: 'bdspanogeelhcjwcpuil.supabase.co',
        pathname: '/storage/v1/object/public/**',
      },
      {
        // As fotos das listas passaram a ser servidas por URL ASSINADA (o
        // otimizador busca a imagem sem os cookies, então rota protegida não
        // serve). Sem este padrão o Next recusa a URL e o avatar vem quebrado.
        protocol: 'https',
        hostname: 'bdspanogeelhcjwcpuil.supabase.co',
        pathname: '/storage/v1/object/sign/**',
      },
    ],
  },

  /**
   * O endereço oficial passou a ser `recrutamento.browniedoton.com.br`
   * (decisão do dono, 20/10/2026). O `.com` continua no ar e manda quem chega
   * nele para o novo — assim nenhum QR code, anúncio ou link de currículo já
   * distribuído deixa de funcionar.
   *
   * `/api/**` fica DE FORA do redirecionamento de propósito: o D4Sign grava a
   * URL de callback no momento em que o contrato é enviado, então contratos
   * que ainda estão em assinatura têm `https://recrutamento.browniedoton.com/
   * api/webhooks/d4sign` registrado lá fora. Cliente HTTP seguindo 301 pode
   * virar GET ou simplesmente não seguir — o callback de assinatura sumiria
   * sem erro visível. Servindo a API nos dois domínios, isso não acontece.
   */
  async redirects() {
    return [
      {
        source: '/:caminho((?!api/).*)',
        has: [{ type: 'host', value: 'recrutamento.browniedoton.com' }],
        destination: 'https://recrutamento.browniedoton.com.br/:caminho',
        permanent: true,
      },
    ]
  },

  /**
   * Cabeçalhos de proteção em todas as respostas (pedido do dono, 09/12/2026).
   * - Ninguém de fora abre o Recrutamento dentro de um quadro (clickjacking):
   *   nenhum site da casa embute estas páginas — conferido antes de ligar.
   * - O navegador não "adivinha" o tipo de arquivo (nosniff).
   * - Plugins (<object>/<embed>) e troca do endereço-base ficam proibidos.
   * - Câmera, microfone, localização e pagamento ficam desligados: o app não
   *   usa nenhum deles.
   * A restrição de origem dos scripts (script-src) fica para depois: o Next
   * injeta scripts inline e exigiria nonce por requisição no proxy.
   */
  async headers() {
    return [
      {
        source: '/:path*',
        headers: [
          { key: 'Content-Security-Policy', value: "frame-ancestors 'self'; object-src 'none'; base-uri 'self'" },
          { key: 'X-Frame-Options', value: 'SAMEORIGIN' },
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
          { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=(), payment=(), usb=()' },
        ],
      },
    ]
  },
};

export default nextConfig;
