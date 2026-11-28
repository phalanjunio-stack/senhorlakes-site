/* ──────────────────────────────────────────────────────────
   O SERVIDOR DO PAINEL

   O site é um monte de arquivo parado; este código só existe para os
   endereços que começam com /api. Ele faz três coisas:

     1. confere quem está entrando
     2. lê o conteúdo atual
     3. grava o conteúdo novo

   A gravação vai para o GitHub com uma chave que mora aqui no servidor.
   É por isso que quem usa o painel não precisa de conta no GitHub: a
   chave é do site, não da pessoa.
   ────────────────────────────────────────────────────────── */

import schema from "../content/painel-schema.json";

export interface Env {
  /** Os arquivos publicados do site, para servir áudio pedaço por pedaço. */
  ASSETS: { fetch: (pedido: Request) => Promise<Response> };
  /** E-mail que pode entrar. */
  ADMIN_EMAIL: string;
  /** Senha guardada como pbkdf2$iteracoes$sal$hash — nunca em texto puro. */
  ADMIN_SENHA_HASH: string;
  /** Chave que assina o cookie de sessão. */
  SESSAO_SEGREDO: string;
  /** Chave do GitHub com permissão de escrever neste repositório. */
  GITHUB_TOKEN: string;
  /** "dono/repositorio" */
  GITHUB_REPO: string;
  /** Palco ao vivo: qual música o admin está tocando agora (Durable Object). */
  PALCO?: { idFromName(nome: string): unknown; get(id: unknown): { fetch(pedido: Request): Promise<Response> } };
}

/* ── Palco ao vivo ─────────────────────────────────────────
   Na hora do show o celular do admin avisa aqui em que música está, e
   o app de cada integrante pergunta a cada segundo e meio e vai junto.
   Um Durable Object é um "quadro" único na Cloudflare: todo mundo lê
   e escreve no mesmo lugar, na hora, de qualquer internet (até 4G). */
type Armazem = { get(chave: string): Promise<unknown>; put(chave: string, valor: unknown): Promise<void> };

export class PalcoAoVivo {
  private armazem: Armazem;
  private agora: Record<string, unknown> | null = null;

  constructor(estado: { storage: Armazem }) {
    this.armazem = estado.storage;
  }

  async fetch(pedido: Request): Promise<Response> {
    if (pedido.method === "POST") {
      const novo = (await pedido.json().catch(() => null)) as Record<string, unknown> | null;
      if (!novo || typeof novo !== "object") return json({ erro: "pedido inválido" }, { status: 400 });
      this.agora = { ...novo, ts: Date.now() };
      await this.armazem.put("agora", this.agora);
      return json({ ok: true, ts: this.agora.ts });
    }
    if (!this.agora) this.agora = ((await this.armazem.get("agora")) as Record<string, unknown>) ?? null;
    return json(this.agora ?? { ativo: false });
  }
}

const COOKIE = "sessao";
const DURACAO_SESSAO = 60 * 60 * 24 * 7; // sete dias
const RAMO = "main";

/* Cada seção do painel sabe em que arquivo mora. A lista vem do mesmo
   schema que desenha os formulários, então não existe um segundo lugar
   para esquecer de atualizar. */
const ARQUIVOS: Record<string, string> = Object.fromEntries(
  (schema as Array<{ chave: string; arquivo: string; nome: string }>).map((s) => [s.chave, s.arquivo]),
);
const NOMES: Record<string, string> = Object.fromEntries(
  (schema as Array<{ chave: string; arquivo: string; nome: string }>).map((s) => [s.chave, s.nome]),
);

/* ── Texto e bytes ─────────────────────────────────────── */

function bytesParaBase64(bytes: Uint8Array): string {
  /* Em pedaços porque espalhar um array grande como argumentos estoura
     a pilha de chamadas — e conteúdo de história passa fácil disso. */
  let binario = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binario += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binario);
}

function base64ParaBytes(b64: string): Uint8Array {
  const binario = atob(b64);
  const bytes = new Uint8Array(binario.length);
  for (let i = 0; i < binario.length; i += 1) bytes[i] = binario.charCodeAt(i);
  return bytes;
}

const textoParaBase64 = (texto: string) => bytesParaBase64(new TextEncoder().encode(texto));
const base64ParaTexto = (b64: string) => new TextDecoder().decode(base64ParaBytes(b64));

function base64Url(bytes: Uint8Array): string {
  return bytesParaBase64(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function deBase64Url(texto: string): Uint8Array {
  const b64 = texto.replace(/-/g, "+").replace(/_/g, "/");
  return base64ParaBytes(b64 + "=".repeat((4 - (b64.length % 4)) % 4));
}

/** Compara sem deixar o tempo de resposta contar quantos bytes bateram. */
function igualNoTempo(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diferenca = 0;
  for (let i = 0; i < a.length; i += 1) diferenca |= a[i] ^ b[i];
  return diferenca === 0;
}

/* ── Senha ─────────────────────────────────────────────── */

/**
 * Confere a senha contra o hash guardado.
 *
 * PBKDF2 com muitas voltas de propósito: mesmo que alguém leve o hash
 * embora, testar senha por senha fica caro. E a comparação é feita em
 * tempo constante — senão o próprio relógio entrega quantos bytes
 * estavam certos.
 */
async function senhaConfere(senha: string, guardado: string): Promise<boolean> {
  const [algoritmo, voltas, salB64, hashB64] = (guardado ?? "").split("$");

  /* Valor colado torto — com quebra de linha no meio, faltando um
     pedaço, vindo de outro formato — não pode derrubar o servidor. Sem
     esta conferência o código seguia adiante e estourava lá dentro, e
     quem estava configurando via só um 500 sem explicação. */
  if (algoritmo !== "pbkdf2" || !voltas || !salB64 || !hashB64 || !Number(voltas)) {
    console.error("ADMIN_SENHA_HASH está num formato que não reconheço");
    return false;
  }

  const chave = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(senha),
    "PBKDF2",
    false,
    ["deriveBits"],
  );
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt: base64ParaBytes(salB64), iterations: Number(voltas) },
    chave,
    256,
  );
  return igualNoTempo(new Uint8Array(bits), base64ParaBytes(hashB64));
}

/* ── Sessão ────────────────────────────────────────────── */

async function chaveDeAssinatura(segredo: string): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(segredo),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );
}

/**
 * O cookie carrega e-mail e validade, assinados.
 *
 * Assinado e não criptografado: não tem segredo ali dentro, e o que
 * importa é que ninguém consiga forjar um. Sem a chave do servidor,
 * mudar qualquer letra invalida a assinatura.
 */
async function criarSessao(email: string, segredo: string): Promise<string> {
  const corpo = base64Url(
    new TextEncoder().encode(
      JSON.stringify({ email, expira: Math.floor(Date.now() / 1000) + DURACAO_SESSAO }),
    ),
  );
  const assinatura = await crypto.subtle.sign(
    "HMAC",
    await chaveDeAssinatura(segredo),
    new TextEncoder().encode(corpo),
  );
  return `${corpo}.${base64Url(new Uint8Array(assinatura))}`;
}

async function sessaoVale(token: string | null, env: Env): Promise<boolean> {
  if (!token) return false;
  const [corpo, assinatura] = token.split(".");
  if (!corpo || !assinatura) return false;

  const confere = await crypto.subtle.verify(
    "HMAC",
    await chaveDeAssinatura(env.SESSAO_SEGREDO),
    deBase64Url(assinatura),
    new TextEncoder().encode(corpo),
  );
  if (!confere) return false;

  try {
    const dados = JSON.parse(new TextDecoder().decode(deBase64Url(corpo)));
    /* Mesmo assinado, o cookie vence. E se o e-mail que pode entrar
       mudar, as sessões antigas morrem junto. */
    return dados.expira > Math.floor(Date.now() / 1000) && dados.email === env.ADMIN_EMAIL;
  } catch {
    return false;
  }
}

function lerCookie(pedido: Request, nome: string): string | null {
  const cru = pedido.headers.get("cookie");
  if (!cru) return null;
  for (const parte of cru.split(";")) {
    const [chave, ...resto] = parte.trim().split("=");
    if (chave === nome) return resto.join("=");
  }
  return null;
}

function cookieDeSessao(token: string, segundos: number): string {
  /* HttpOnly: o JavaScript da página não lê o cookie, então um script
     injetado não leva a sessão embora. Secure: só viaja em HTTPS.
     SameSite=Strict: outro site não consegue usar a sessão em nome de
     quem está logado. */
  return `${COOKIE}=${token}; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=${segundos}`;
}

/* ── GitHub ────────────────────────────────────────────── */

function cabecalhosGitHub(env: Env): HeadersInit {
  return {
    authorization: `Bearer ${env.GITHUB_TOKEN}`,
    accept: "application/vnd.github+json",
    "user-agent": "painel-sr-lakes",
  };
}

async function lerArquivo(caminho: string, env: Env) {
  const url = `https://api.github.com/repos/${env.GITHUB_REPO}/contents/${caminho}?ref=${RAMO}`;
  const resposta = await fetch(url, { headers: cabecalhosGitHub(env) });
  if (!resposta.ok) return null;
  const corpo = (await resposta.json()) as { content: string; sha: string };
  return {
    dados: JSON.parse(base64ParaTexto(corpo.content.replace(/\n/g, ""))),
    versao: corpo.sha,
  };
}

async function gravarArquivo(caminho: string, dados: unknown, versao: string | null, env: Env) {
  const url = `https://api.github.com/repos/${env.GITHUB_REPO}/contents/${caminho}`;
  /* Dois espaços de recuo e quebra no fim: é como os arquivos de
     conteúdo já estão escritos. Sem isso, cada salvamento pelo painel
     viraria um diff gigante de formatação. */
  const texto = `${JSON.stringify(dados, null, 2)}\n`;
  const nome = NOMES[Object.keys(ARQUIVOS).find((c) => ARQUIVOS[c] === caminho) ?? ""] ?? caminho;

  return fetch(url, {
    method: "PUT",
    headers: { ...cabecalhosGitHub(env), "content-type": "application/json" },
    body: JSON.stringify({
      message: `${nome} (pelo painel)`,
      content: textoParaBase64(texto),
      sha: versao ?? undefined,
      branch: RAMO,
      committer: { name: "Painel Sr. Lakes", email: env.ADMIN_EMAIL },
    }),
  });
}

/* ── Imagens ───────────────────────────────────────────── */

/** "Foto do Show — Sete Lagoas.JPG" vira "foto-do-show-sete-lagoas.jpg". */
function nomeLimpo(original: string): string {
  const ponto = original.lastIndexOf(".");
  const extensao = (ponto > 0 ? original.slice(ponto + 1) : "jpg").toLowerCase();
  const base = (ponto > 0 ? original.slice(0, ponto) : original)
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")   // tira acento
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
  return `${base || "foto"}.${extensao}`;
}

/** Já existe um arquivo com esse nome? */
async function existe(caminho: string, env: Env): Promise<boolean> {
  const url = `https://api.github.com/repos/${env.GITHUB_REPO}/contents/${caminho}?ref=${RAMO}`;
  const resposta = await fetch(url, { headers: cabecalhosGitHub(env) });
  return resposta.ok;
}

/**
 * Acha um nome livre em public/img.
 *
 * Sem isto, subir uma foto com nome repetido sobrescreveria a antiga
 * sem avisar — e a antiga pode estar sendo usada em outra parte do site.
 */
async function nomeLivre(nome: string, env: Env): Promise<string> {
  const ponto = nome.lastIndexOf(".");
  const base = nome.slice(0, ponto);
  const extensao = nome.slice(ponto);

  for (let tentativa = 1; tentativa <= 20; tentativa += 1) {
    const candidato = tentativa === 1 ? nome : `${base}-${tentativa}${extensao}`;
    if (!(await existe(`public/img/${candidato}`, env))) return candidato;
  }
  /* Vinte nomes ocupados é sinal de outra coisa errada; o relógio
     garante um nome livre em vez de devolver erro para quem só queria
     subir uma foto. */
  return `${base}-${Date.now().toString(36)}${extensao}`;
}

const TIPOS_DE_IMAGEM = new Set(["image/jpeg", "image/png", "image/webp", "image/avif"]);
const TAMANHO_MAXIMO = 12 * 1024 * 1024;

/* ── Áudio ─────────────────────────────────────────────── */

/**
 * Serve as músicas aceitando pedido de pedaço.
 *
 * A entrega de arquivos estáticos da Cloudflare ignora o cabeçalho
 * Range: o navegador pede "do minuto 2 em diante" e recebe a música
 * inteira desde o começo. O player então volta para o zero toda vez que
 * alguém arrasta a barra — que foi exatamente o defeito relatado.
 *
 * Aqui o arquivo é buscado inteiro e a fatia pedida é devolvida com 206.
 * Cinco megabytes na memória de um Worker é folgado, e o ganho é a barra
 * do player voltar a funcionar.
 */
async function servirAudio(pedido: Request, url: URL, env: Env): Promise<Response> {
  const original = await env.ASSETS.fetch(new Request(url.toString(), { method: "GET" }));
  if (!original.ok) return original;

  const bytes = new Uint8Array(await original.arrayBuffer());
  const tipo = original.headers.get("content-type") ?? "audio/mpeg";
  /* Uma semana de cache: música não muda depois de publicada, e cada
     pedido evitado é um Worker que não precisa acordar. */
  const comuns = {
    "content-type": tipo,
    "accept-ranges": "bytes",
    "cache-control": "public, max-age=604800",
  };

  const alcance = pedido.headers.get("range");
  if (!alcance) {
    return new Response(pedido.method === "HEAD" ? null : bytes, {
      status: 200,
      headers: { ...comuns, "content-length": String(bytes.length) },
    });
  }

  /* "bytes=1000-2000", "bytes=1000-" e "bytes=-500" (os últimos 500). */
  const pedaco = /^bytes=(\d*)-(\d*)$/.exec(alcance.trim());
  if (!pedaco || (!pedaco[1] && !pedaco[2])) {
    return new Response(null, {
      status: 416,
      headers: { ...comuns, "content-range": `bytes */${bytes.length}` },
    });
  }

  const inicio = pedaco[1] ? Number(pedaco[1]) : bytes.length - Number(pedaco[2]);
  const fim = pedaco[1] && pedaco[2] ? Number(pedaco[2]) : bytes.length - 1;
  const de = Math.max(0, inicio);
  const ate = Math.min(bytes.length - 1, fim);

  if (de > ate) {
    return new Response(null, {
      status: 416,
      headers: { ...comuns, "content-range": `bytes */${bytes.length}` },
    });
  }

  const fatia = bytes.subarray(de, ate + 1);
  return new Response(pedido.method === "HEAD" ? null : fatia, {
    status: 206,
    headers: {
      ...comuns,
      "content-length": String(fatia.length),
      "content-range": `bytes ${de}-${ate}/${bytes.length}`,
    },
  });
}

/* ── Respostas ─────────────────────────────────────────── */

const json = (corpo: unknown, inicio: ResponseInit = {}) =>
  new Response(JSON.stringify(corpo), {
    ...inicio,
    headers: { "content-type": "application/json; charset=utf-8", ...(inicio.headers ?? {}) },
  });

/* ── Cifras da banda ───────────────────────────────────────
   O site é só o canal de atualização do CifraPalco. O repertório mora
   em content/cifras.json, aqui no GitHub.

     • Ler é aberto: o app de cada integrante busca sozinho, sem senha.
     • Gravar é só do admin: ele entra no programa (PC ou tablet) com o
       mesmo e-mail e senha do painel /admin e recebe uma chave que vale
       um ano. Trocar a senha do painel derruba as chaves antigas. */

const ARQUIVO_CIFRAS = "content/cifras.json";
const DURACAO_CHAVE = 60 * 60 * 24 * 365;

/* O programa do PC fala de http://127.0.0.1 e o app do celular de um
   arquivo local: sem estes cabeçalhos o navegador deles barra a resposta. */
const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, PUT, POST, OPTIONS",
  "access-control-allow-headers": "authorization, content-type",
  "access-control-max-age": "86400",
};

const jsonCifras = (corpo: unknown, inicio: ResponseInit = {}) =>
  json(corpo, { ...inicio, headers: { ...CORS, ...(inicio.headers ?? {}) } });

/** Pedaço do hash da senha que vai dentro da chave: trocou a senha, a chave antiga não vale mais. */
const marcaDaSenha = (hash: string) => (hash.split("$")[3] ?? "").slice(0, 12);

async function criarChaveAdmin(env: Env): Promise<string> {
  const corpo = base64Url(
    new TextEncoder().encode(
      JSON.stringify({
        tipo: "cifras-admin",
        senha: marcaDaSenha(env.ADMIN_SENHA_HASH),
        expira: Math.floor(Date.now() / 1000) + DURACAO_CHAVE,
      }),
    ),
  );
  const assinatura = await crypto.subtle.sign(
    "HMAC",
    await chaveDeAssinatura(env.SESSAO_SEGREDO),
    new TextEncoder().encode(corpo),
  );
  return `${corpo}.${base64Url(new Uint8Array(assinatura))}`;
}

async function chaveAdminVale(token: string | null, env: Env): Promise<boolean> {
  if (!token) return false;
  const [corpo, assinatura] = token.split(".");
  if (!corpo || !assinatura) return false;
  const confere = await crypto.subtle.verify(
    "HMAC",
    await chaveDeAssinatura(env.SESSAO_SEGREDO),
    deBase64Url(assinatura),
    new TextEncoder().encode(corpo),
  );
  if (!confere) return false;
  try {
    const dados = JSON.parse(new TextDecoder().decode(deBase64Url(corpo)));
    return (
      dados.tipo === "cifras-admin" &&
      dados.expira > Math.floor(Date.now() / 1000) &&
      dados.senha === marcaDaSenha(env.ADMIN_SENHA_HASH)
    );
  } catch {
    return false;
  }
}

/** Admin pela chave do programa, ou pelo login do painel neste navegador. */
async function ehAdmin(pedido: Request, env: Env): Promise<boolean> {
  const cabecalho = pedido.headers.get("authorization") ?? "";
  if (cabecalho.startsWith("Bearer ") && (await chaveAdminVale(cabecalho.slice(7).trim(), env))) return true;
  return sessaoVale(lerCookie(pedido, COOKIE), env);
}

type Repertorio = { songs: unknown[]; setlists: unknown[]; salvoEm?: string };

/** Lê content/cifras.json. Arquivo que ainda não existe é repertório vazio, não erro. */
async function lerCifras(env: Env): Promise<{ dados: Repertorio; versao: string | null } | null> {
  const url = `https://api.github.com/repos/${env.GITHUB_REPO}/contents/${ARQUIVO_CIFRAS}?ref=${RAMO}`;
  const resposta = await fetch(url, { headers: cabecalhosGitHub(env) });
  if (resposta.status === 404) return { dados: { songs: [], setlists: [] }, versao: null };
  if (!resposta.ok) return null;
  const corpo = (await resposta.json()) as { content?: string; sha: string };
  let texto: string;
  if (corpo.content) {
    texto = base64ParaTexto(corpo.content.replace(/\n/g, ""));
  } else {
    /* Acima de 1 MB o GitHub não manda o conteúdo junto; busca o arquivo cru. */
    const cru = await fetch(url, {
      headers: { ...cabecalhosGitHub(env), accept: "application/vnd.github.raw" },
    });
    if (!cru.ok) return null;
    texto = await cru.text();
  }
  const dados = JSON.parse(texto) as Repertorio;
  return {
    dados: { songs: dados.songs ?? [], setlists: dados.setlists ?? [], salvoEm: dados.salvoEm },
    versao: corpo.sha,
  };
}

async function atenderCifras(pedido: Request, rota: string, env: Env): Promise<Response> {
  if (pedido.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });

  /* Ler: aberto a todos (o app da banda busca daqui) */
  if (rota === "/api/cifras" && pedido.method === "GET") {
    const atual = await lerCifras(env);
    return atual
      ? jsonCifras(atual, { headers: { "cache-control": "no-store" } })
      : jsonCifras({ erro: "não consegui ler" }, { status: 502 });
  }

  /* O admin entra no programa com o login do painel */
  if (rota === "/api/cifras/entrar" && pedido.method === "POST") {
    const { email, senha } = (await pedido.json().catch(() => ({}))) as { email?: string; senha?: string };
    const ok =
      typeof email === "string" &&
      typeof senha === "string" &&
      email.trim().toLowerCase() === env.ADMIN_EMAIL.trim().toLowerCase() &&
      (await senhaConfere(senha, env.ADMIN_SENHA_HASH));
    if (!ok) return jsonCifras({ erro: "e-mail ou senha não conferem" }, { status: 401 });
    return jsonCifras({ ok: true, chave: await criarChaveAdmin(env) });
  }

  if (!(await ehAdmin(pedido, env))) return jsonCifras({ erro: "só o admin muda as cifras" }, { status: 401 });

  if (rota === "/api/cifras" && pedido.method === "PUT") {
    const { dados, versao, resumo } = (await pedido.json().catch(() => ({}))) as {
      dados?: Repertorio;
      versao?: string | null;
      resumo?: string;
    };
    if (!dados || !Array.isArray(dados.songs) || !Array.isArray(dados.setlists)) {
      return jsonCifras({ erro: "repertório inválido (songs/setlists)" }, { status: 400 });
    }
    const salvo: Repertorio = { songs: dados.songs, setlists: dados.setlists, salvoEm: new Date().toISOString() };
    const texto = `${JSON.stringify(salvo, null, 2)}\n`;
    const titulo = String(resumo ?? "").replace(/[\r\n]+/g, " ").trim().slice(0, 80);
    const resposta = await fetch(`https://api.github.com/repos/${env.GITHUB_REPO}/contents/${ARQUIVO_CIFRAS}`, {
      method: "PUT",
      headers: { ...cabecalhosGitHub(env), "content-type": "application/json" },
      body: JSON.stringify({
        message: `Cifras: ${titulo || "repertório atualizado"} (CifraPalco)`,
        content: textoParaBase64(texto),
        sha: versao ?? undefined,
        branch: RAMO,
        committer: { name: "CifraPalco", email: env.ADMIN_EMAIL },
      }),
    });
    /* 409/422: o arquivo mudou desde que quem pediu leu. Quem pediu lê de
       novo, junta as duas versões e manda outra vez. */
    if (resposta.status === 409 || resposta.status === 422) {
      return jsonCifras({ erro: "mudou no meio" }, { status: 409 });
    }
    if (!resposta.ok) return jsonCifras({ erro: "não consegui gravar" }, { status: 502 });
    const corpo = (await resposta.json()) as { content?: { sha?: string } };
    return jsonCifras({ ok: true, versao: corpo.content?.sha ?? null, salvoEm: salvo.salvoEm });
  }

  return jsonCifras({ erro: "rota não existe" }, { status: 404 });
}

/** /api/palco — GET aberto (a banda segue), POST só do admin (quem transmite). */
async function atenderPalco(pedido: Request, env: Env): Promise<Response> {
  if (pedido.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  if (!env.PALCO) return jsonCifras({ erro: "palco ao vivo não configurado" }, { status: 503 });
  const quadro = env.PALCO.get(env.PALCO.idFromName("sr-lakes"));

  if (pedido.method === "GET") {
    const r = await quadro.fetch(new Request("https://palco/agora"));
    return jsonCifras(await r.json(), { headers: { "cache-control": "no-store" } });
  }
  if (pedido.method === "POST") {
    if (!(await ehAdmin(pedido, env))) return jsonCifras({ erro: "só o admin transmite" }, { status: 401 });
    const corpo = (await pedido.json().catch(() => null)) as Record<string, unknown> | null;
    if (!corpo) return jsonCifras({ erro: "pedido inválido" }, { status: 400 });
    /* Só o necessário, com tamanho limitado: ninguém usa o quadro para guardar outra coisa */
    const texto = (v: unknown, max = 120) => String(v ?? "").slice(0, max);
    const agora = {
      ativo: corpo.ativo !== false,
      setlistId: texto(corpo.setlistId),
      itemId: texto(corpo.itemId),
      songId: texto(corpo.songId),
      titulo: texto(corpo.titulo),
      tom: texto(corpo.tom, 12),
    };
    const r = await quadro.fetch(new Request("https://palco/agora", { method: "POST", body: JSON.stringify(agora) }));
    return jsonCifras(await r.json());
  }
  return jsonCifras({ erro: "rota não existe" }, { status: 404 });
}

/* ── Porta de entrada ──────────────────────────────────── */

export default {
  async fetch(pedido: Request, env: Env): Promise<Response> {
    /* Qualquer estouro daqui para dentro vira uma resposta JSON com
       explicação. Sem isto a Cloudflare devolve a página dela de "error
       code 1101", que não diz nada a quem está do outro lado e obriga a
       ir caçar no log. */
    try {
      return await atender(pedido, env);
    } catch (erro) {
      console.error("estourou:", erro);
      return json({ erro: "o servidor do painel falhou" }, { status: 500 });
    }
  },
};

async function atender(pedido: Request, env: Env): Promise<Response> {
    const url = new URL(pedido.url);
    const rota = url.pathname;

    if (rota.startsWith("/audio/")) return servirAudio(pedido, url, env);

    if (!rota.startsWith("/api/")) return new Response("Não encontrado", { status: 404 });

    /* Segredo faltando é o erro mais provável de quem está configurando
       o painel pela primeira vez. Sem esta conferência ele estouraria
       lá dentro com um 500 mudo, e quem está do outro lado ficaria
       adivinhando qual valor não foi colado. */
    const faltando = (
      ["ADMIN_EMAIL", "ADMIN_SENHA_HASH", "SESSAO_SEGREDO", "GITHUB_TOKEN", "GITHUB_REPO"] as const
    ).filter((nome) => !env[nome]);

    if (faltando.length > 0) {
      return json(
        { erro: "painel não configurado", faltando },
        { status: 503 },
      );
    }

    /* Cifras da banda: leitura aberta, gravação só do admin */
    if (rota === "/api/cifras" || rota.startsWith("/api/cifras/")) return atenderCifras(pedido, rota, env);
    if (rota === "/api/palco") return atenderPalco(pedido, env);

    /* Entrar */
    if (rota === "/api/entrar" && pedido.method === "POST") {
      const { email, senha } = (await pedido.json().catch(() => ({}))) as {
        email?: string;
        senha?: string;
      };
      const ok =
        typeof email === "string" &&
        typeof senha === "string" &&
        email.trim().toLowerCase() === env.ADMIN_EMAIL.trim().toLowerCase() &&
        (await senhaConfere(senha, env.ADMIN_SENHA_HASH));

      if (!ok) return json({ erro: "não confere" }, { status: 401 });

      const token = await criarSessao(env.ADMIN_EMAIL, env.SESSAO_SEGREDO);
      return json({ ok: true }, { headers: { "set-cookie": cookieDeSessao(token, DURACAO_SESSAO) } });
    }

    /* Sair — apaga o cookie mandando um vencido */
    if (rota === "/api/sair" && pedido.method === "POST") {
      return json({ ok: true }, { headers: { "set-cookie": cookieDeSessao("", 0) } });
    }

    const entrou = await sessaoVale(lerCookie(pedido, COOKIE), env);

    if (rota === "/api/sessao") {
      return entrou ? json({ ok: true }) : json({ erro: "fora" }, { status: 401 });
    }

    /* Daqui para baixo, só quem entrou */
    if (!entrou) return json({ erro: "fora" }, { status: 401 });

    if (rota === "/api/imagem" && pedido.method === "POST") {
      const tipo = pedido.headers.get("content-type") ?? "";
      if (!TIPOS_DE_IMAGEM.has(tipo)) {
        return json({ erro: "só aceito imagem (jpg, png, webp ou avif)" }, { status: 415 });
      }

      const bytes = new Uint8Array(await pedido.arrayBuffer());
      if (bytes.length === 0) return json({ erro: "arquivo vazio" }, { status: 400 });
      if (bytes.length > TAMANHO_MAXIMO) {
        return json({ erro: "imagem grande demais" }, { status: 413 });
      }

      const pedido_nome = url.searchParams.get("nome") ?? "foto.jpg";
      const nome = await nomeLivre(nomeLimpo(pedido_nome), env);

      const resposta = await fetch(
        `https://api.github.com/repos/${env.GITHUB_REPO}/contents/public/img/${nome}`,
        {
          method: "PUT",
          headers: { ...cabecalhosGitHub(env), "content-type": "application/json" },
          body: JSON.stringify({
            message: `Foto ${nome} (pelo painel)`,
            content: bytesParaBase64(bytes),
            branch: RAMO,
            committer: { name: "Painel Sr. Lakes", email: env.ADMIN_EMAIL },
          }),
        },
      );
      if (!resposta.ok) return json({ erro: "não consegui guardar a imagem" }, { status: 502 });

      /* O caminho que volta é o que o site usa — /img/nome, sem o
         "public", que só existe na organização do repositório. */
      return json({ ok: true, caminho: `/img/${nome}` });
    }

    const conteudo = rota.match(/^\/api\/conteudo\/([\w-]+)$/);
    if (conteudo) {
      const caminho = ARQUIVOS[conteudo[1]];
      if (!caminho) return json({ erro: "seção não existe" }, { status: 404 });

      if (pedido.method === "GET") {
        const arquivo = await lerArquivo(caminho, env);
        return arquivo
          ? json(arquivo)
          : json({ erro: "não consegui ler" }, { status: 502 });
      }

      if (pedido.method === "PUT") {
        const { dados, versao } = (await pedido.json().catch(() => ({}))) as {
          dados?: unknown;
          versao?: string | null;
        };
        if (dados === undefined) return json({ erro: "sem conteúdo" }, { status: 400 });

        const resposta = await gravarArquivo(caminho, dados, versao ?? null, env);

        /* 409 é o GitHub dizendo que o arquivo mudou desde que o painel
           leu. Devolvo igual para a tela poder avisar em vez de
           atropelar o que a outra pessoa escreveu. */
        if (resposta.status === 409) return json({ erro: "mudou no meio" }, { status: 409 });
        if (!resposta.ok) return json({ erro: "não consegui gravar" }, { status: 502 });

        const corpo = (await resposta.json()) as { content?: { sha?: string } };
        return json({ ok: true, versao: corpo.content?.sha ?? null });
      }
    }

  return json({ erro: "rota não existe" }, { status: 404 });
}
