"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { ArrowLeft, Download, LoaderCircle, LogOut, Search, Smartphone } from "lucide-react";
import Folha from "@/components/cifras/Folha";
import { combina, type Repertorio } from "@/components/cifras/formato";

/* ──────────────────────────────────────────────────────────
   CIFRAS DA BANDA

   O site é o canal de atualização do CifraPalco: o admin cifra no
   programa do PC ou no tablet, o repertório vai para
   content/cifras.json no GitHub, e esta página só mostra.

   Quem entra:
     • o admin, com a senha da banda;
     • a banda, pelo QR Code de convite do tablet do admin
       (/cifras/#convite=...). Dali o celular abre o app CifraPalco já
       conectado, e o app passa a receber as músicas sozinho.
   ────────────────────────────────────────────────────────── */

type Estado = "verificando" | "fora" | "dentro" | "sem-senha";

const PACOTE_APP = "com.cifrapalco.app";

function linkDoApp(chave: string, origem: string): string {
  const fallback = encodeURIComponent(`${origem}/CifraPalco.apk`);
  const dados = `convite?chave=${encodeURIComponent(chave)}&url=${encodeURIComponent(origem)}`;
  return `intent://${dados}#Intent;scheme=cifrapalco;package=${PACOTE_APP};S.browser_fallback_url=${fallback};end`;
}

export default function CifrasPage() {
  const [estado, setEstado] = useState<Estado>("verificando");
  const [papel, setPapel] = useState<"admin" | "membro" | null>(null);
  const [repertorio, setRepertorio] = useState<Repertorio>({ songs: [], setlists: [] });
  const [aberta, setAberta] = useState<string | null>(null);
  const [busca, setBusca] = useState("");
  const [senha, setSenha] = useState("");
  const [erro, setErro] = useState("");
  const [enviando, setEnviando] = useState(false);
  const [convite, setConvite] = useState<string | null>(null);
  const [android, setAndroid] = useState(false);

  const carregar = useCallback(async () => {
    try {
      const r = await fetch("/api/cifras", { credentials: "same-origin", cache: "no-store" });
      if (r.status === 503) return setEstado("sem-senha");
      if (!r.ok) return setEstado("fora");
      const corpo = (await r.json()) as { dados: Repertorio; papel?: "admin" | "membro" };
      setRepertorio(corpo.dados);
      setPapel(corpo.papel ?? null);
      setEstado("dentro");
    } catch {
      setEstado("fora");
    }
  }, []);

  /* Chegou pelo QR Code: troca a chave do convite por cookie e tira ela do endereço */
  useEffect(() => {
    const iniciar = async () => {
      setAndroid(/android/i.test(navigator.userAgent));
      const achado = window.location.hash.match(/convite=([^&]+)/);
      if (achado) {
        const chave = decodeURIComponent(achado[1]);
        history.replaceState(null, "", window.location.pathname);
        const r = await fetch("/api/cifras/convite/entrar", {
          method: "POST",
          headers: { "content-type": "application/json" },
          credentials: "same-origin",
          body: JSON.stringify({ chave }),
        }).catch(() => null);
        if (r?.ok) {
          sessionStorage.setItem("cifrapalco-convite", chave);
        } else {
          setErro("Este convite venceu. Peça um QR Code novo ao admin.");
        }
      }
      setConvite(sessionStorage.getItem("cifrapalco-convite"));
      await carregar();
    };
    const id = setTimeout(iniciar, 0);
    return () => clearTimeout(id);
  }, [carregar]);

  /* Busca de novo a cada meio minuto: o que o admin mudar aparece sozinho. */
  useEffect(() => {
    if (estado !== "dentro") return;
    const id = setInterval(carregar, 30_000);
    return () => clearInterval(id);
  }, [estado, carregar]);

  const entrar = async (e: React.FormEvent) => {
    e.preventDefault();
    setErro("");
    setEnviando(true);
    try {
      const r = await fetch("/api/cifras/entrar", {
        method: "POST",
        headers: { "content-type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({ senha }),
      });
      if (r.ok) {
        setSenha("");
        await carregar();
        return;
      }
      setErro(r.status === 401 ? "Senha não confere." : "Não consegui falar com o servidor.");
    } catch {
      setErro("Sem conexão com o servidor.");
    } finally {
      setEnviando(false);
    }
  };

  const sair = async () => {
    await fetch("/api/cifras/sair", { method: "POST", credentials: "same-origin" }).catch(() => {});
    sessionStorage.removeItem("cifrapalco-convite");
    setConvite(null);
    setAberta(null);
    setEstado("fora");
  };

  const lista = useMemo(
    () => repertorio.songs.filter((m) => combina(m, busca)).sort((a, b) => a.title.localeCompare(b.title, "pt-BR")),
    [repertorio.songs, busca],
  );

  if (estado === "verificando") {
    return (
      <main className="grid min-h-[70svh] place-items-center pt-24">
        <LoaderCircle className="animate-spin text-muted" size={28} aria-label="Carregando" />
      </main>
    );
  }

  if (estado === "sem-senha") {
    return (
      <main className="page-width pt-36 pb-24">
        <p className="eyebrow eyebrow-gold">Cifras</p>
        <h1 className="font-display mt-4 text-4xl font-extrabold tracking-[-0.04em] uppercase">Quase pronto</h1>
        <p className="mt-4 max-w-xl text-muted">
          Falta cadastrar a senha da banda no servidor (BANDA_SENHA_HASH). Gere com{" "}
          <code className="text-paper">node scripts/gerar-senha.mjs --banda</code> e cole na Cloudflare.
        </p>
      </main>
    );
  }

  if (estado === "fora") {
    return (
      <main className="grid min-h-[80svh] place-items-center px-5 pt-28 pb-16">
        <div className="w-full max-w-sm">
          <p className="eyebrow eyebrow-gold justify-center">Só para a banda</p>
          <h1 className="font-display mt-4 text-center text-4xl font-extrabold tracking-[-0.04em] uppercase">Cifras</h1>
          <p className="mt-3 text-center text-sm text-muted">
            Integrante da banda: leia o QR Code no tablet do admin. Admin: entre com a senha.
          </p>
          <form onSubmit={entrar} className="mt-8 flex flex-col gap-4">
            <label className="flex flex-col gap-2">
              <span className="text-xs tracking-[0.18em] text-muted uppercase">Senha do admin</span>
              <input
                type="password"
                value={senha}
                onChange={(e) => setSenha(e.target.value)}
                autoComplete="current-password"
                required
                className="rounded-lg border border-[var(--line)] bg-graphite px-4 py-3 text-paper outline-none focus:border-accent"
              />
            </label>
            {erro && (
              <p role="alert" className="text-sm text-gold">
                {erro}
              </p>
            )}
            <button
              type="submit"
              disabled={enviando}
              className="font-display mt-1 inline-flex items-center justify-center gap-2 rounded-full bg-accent px-7 py-3.5 text-sm font-bold tracking-[0.12em] text-ink uppercase transition hover:scale-[1.02] disabled:opacity-60"
            >
              {enviando && <LoaderCircle className="animate-spin" size={16} />}
              {enviando ? "Entrando" : "Entrar"}
            </button>
          </form>
        </div>
      </main>
    );
  }

  const musicaAberta = aberta ? repertorio.songs.find((m) => m.id === aberta) : undefined;
  const origem = typeof window !== "undefined" ? window.location.origin : "";

  return (
    <main className="page-width pt-32 pb-24">
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-[var(--line)] pb-6">
        <div>
          <p className="eyebrow eyebrow-gold">{papel === "admin" ? "Repertório da banda · admin" : "Repertório da banda"}</p>
          <h1 className="font-display mt-3 text-4xl font-extrabold tracking-[-0.04em] uppercase sm:text-5xl">Cifras</h1>
        </div>
        <button
          type="button"
          onClick={sair}
          className="inline-flex items-center gap-2 rounded-full border border-[var(--line)] px-5 py-3 text-xs tracking-[0.18em] text-muted uppercase transition hover:border-accent hover:text-accent"
        >
          <LogOut size={15} /> Sair
        </button>
      </div>

      {/* Integrante que chegou pelo QR: leva para o app, que atualiza sozinho e funciona offline no palco */}
      {convite && (
        <div className="mt-6 flex flex-col gap-4 rounded-2xl border border-accent/40 bg-accent/10 p-5 sm:flex-row sm:items-center sm:justify-between">
          <p className="text-sm text-paper">
            <strong>Use no app CifraPalco:</strong> ele recebe as músicas novas sozinho e funciona sem internet no palco.
          </p>
          <div className="flex shrink-0 flex-wrap gap-2">
            {android && (
              <a
                href={linkDoApp(convite, origem)}
                className="font-display inline-flex items-center gap-2 rounded-full bg-accent px-5 py-2.5 text-xs font-bold tracking-[0.14em] text-ink uppercase"
              >
                <Smartphone size={15} /> Abrir no app
              </a>
            )}
            <a
              href="/CifraPalco.apk"
              className="inline-flex items-center gap-2 rounded-full border border-[var(--line)] px-5 py-2.5 text-xs tracking-[0.14em] text-paper uppercase hover:border-accent"
            >
              <Download size={15} /> Baixar o app
            </a>
          </div>
        </div>
      )}

      {papel === "admin" && (
        <p className="mt-6 text-sm text-muted">
          Para mudar uma música, edite no programa CifraPalco (PC ou tablet). Em poucos segundos ela muda aqui e nos celulares da banda.
        </p>
      )}

      {!musicaAberta && (
        <>
          <label className="mt-8 flex items-center gap-3 rounded-full border border-[var(--line)] bg-graphite px-5 py-3 focus-within:border-accent">
            <Search size={18} className="text-muted" />
            <input
              value={busca}
              onChange={(e) => setBusca(e.target.value)}
              placeholder={`Buscar entre ${repertorio.songs.length} músicas, artista ou tom`}
              className="w-full bg-transparent text-paper outline-none placeholder:text-muted"
            />
          </label>
          <ul className="mt-6 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {lista.map((m) => (
              <li key={m.id}>
                <button
                  type="button"
                  onClick={() => {
                    setAberta(m.id);
                    window.scrollTo({ top: 0 });
                  }}
                  className="flex w-full items-center justify-between gap-3 rounded-xl border border-[var(--line)] bg-graphite px-5 py-4 text-left transition hover:border-accent"
                >
                  <span className="min-w-0">
                    <span className="font-display block truncate text-base font-bold tracking-tight text-paper uppercase">{m.title}</span>
                    <span className="block truncate text-sm text-muted">
                      {m.artist || "Artista não informado"}
                      {m.blocks.length <= 1 ? " · sem cifra ainda" : ""}
                    </span>
                  </span>
                  {m.key && <span className="shrink-0 rounded-md bg-ink px-2.5 py-1 text-sm font-bold text-gold">{m.key}</span>}
                </button>
              </li>
            ))}
          </ul>
          {lista.length === 0 && <p className="mt-10 text-center text-muted">Nenhuma música encontrada.</p>}
        </>
      )}

      {musicaAberta && (
        <div className="mt-8">
          <button
            type="button"
            onClick={() => setAberta(null)}
            className="mb-5 inline-flex items-center gap-2 rounded-full border border-[var(--line)] px-5 py-2.5 text-xs tracking-[0.16em] text-muted uppercase hover:border-accent hover:text-accent"
          >
            <ArrowLeft size={15} /> Todas as músicas
          </button>
          <div className="mx-auto max-w-3xl">
            <Folha musica={musicaAberta} />
          </div>
        </div>
      )}
    </main>
  );
}
