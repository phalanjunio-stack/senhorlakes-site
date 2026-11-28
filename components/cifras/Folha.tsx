import type { Musica, Parte } from "./formato";

/* A folha de palco, igual à do CifraPalco: papel claro, cada parte com o
   nome em cima, a sequência de acordes numa faixa colorida e a letra. */

function letraComNegrito(linha: string) {
  return linha.split(/(\*\*.+?\*\*)/g).map((pedaco, i) =>
    pedaco.startsWith("**") && pedaco.endsWith("**") ? <strong key={i}>{pedaco.slice(2, -2)}</strong> : pedaco,
  );
}

function ParteDaFolha({ parte }: { parte: Parte }) {
  const acordes = parte.chords.split("\n").filter((l) => l.trim());
  const letra = parte.lyrics.split("\n");
  const temLetra = letra.some((l) => l.trim());
  const marcaTexto = parte.lyricBg && parte.lyricBg !== "transparent" ? parte.lyricBg : null;
  const estiloLetra: React.CSSProperties = {
    fontWeight: parte.lyricBold ? 700 : 400,
    fontStyle: parte.lyricItalic ? "italic" : "normal",
    color: parte.lyricColor || undefined,
  };

  return (
    <section className="border-l-[3px] pl-4" style={{ borderColor: parte.chordBg }}>
      {parte.label && (
        <h3 className="text-[0.7rem] font-extrabold tracking-[0.14em] text-[#5b5a52] uppercase">{parte.label}</h3>
      )}
      {acordes.length > 0 && (
        <div
          className="mt-1.5 inline-grid gap-0.5 rounded px-2 py-1 text-[0.95rem] font-extrabold tracking-wide whitespace-pre-wrap text-[#173f3a]"
          style={{ background: `color-mix(in srgb, ${parte.chordBg} 16%, #fffaf0)` }}
        >
          {acordes.map((l, i) => (
            <span key={i}>{l}</span>
          ))}
        </div>
      )}
      {temLetra && (
        <div className="mt-1.5 text-[0.98rem] leading-snug whitespace-pre-wrap text-[#24261f]">
          {letra.map((l, i) => (
            <div key={i}>
              {l.trim() ? (
                <span
                  style={{ ...estiloLetra, background: marcaTexto ? `color-mix(in srgb, ${marcaTexto} 40%, transparent)` : undefined }}
                >
                  {letraComNegrito(l)}
                </span>
              ) : (
                " "
              )}
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

export default function Folha({ musica }: { musica: Musica }) {
  return (
    <article className="rounded-2xl bg-[#fffaf0] p-6 text-[#16181b] shadow-[0_18px_40px_rgba(0,0,0,0.35)] sm:p-9">
      <header className="flex items-start justify-between gap-4 border-b border-black/10 pb-4">
        <div>
          <h2 className="font-display text-3xl font-extrabold tracking-[-0.03em] uppercase">{musica.title || "Sem título"}</h2>
          {(musica.artist || musica.bpm) && (
            <p className="mt-1 text-sm text-[#5b5a52]">{[musica.artist, musica.bpm].filter(Boolean).join(" · ")}</p>
          )}
        </div>
        {musica.key && (
          <div className="rounded-lg bg-[#e3f1ef] px-3 py-1.5 text-center">
            <div className="text-[0.6rem] font-bold tracking-[0.16em] text-[#2b5f58] uppercase">Tom</div>
            <div className="font-display text-xl font-extrabold text-[#173f3a]">{musica.key}</div>
          </div>
        )}
      </header>
      <div className="mt-5 flex flex-col gap-4">
        {musica.blocks.map((p) => (
          <ParteDaFolha key={p.id} parte={p} />
        ))}
      </div>
    </article>
  );
}
