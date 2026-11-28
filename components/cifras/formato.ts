/* ──────────────────────────────────────────────────────────
   O FORMATO DAS CIFRAS

   É o mesmo do CifraPalco (programa do PC e app do celular), que é
   quem grava content/cifras.json. O site só lê e mostra.
   Uma música tem partes (blocks); cada parte tem as cores do tipo
   (introdução, refrão…), a linha de acordes e a letra.
   ────────────────────────────────────────────────────────── */

export type Parte = {
  id: string;
  label: string;
  chords: string;
  lyrics: string;
  interleaved: boolean;
  chordBg: string;
  chordText: string;
  lyricBg: string;
  lyricColor: string;
  lyricBold: boolean;
  lyricItalic: boolean;
};

export type Musica = {
  id: string;
  title: string;
  artist: string;
  key: string;
  bpm: string;
  blocks: Parte[];
};

export type ItemRepertorio = { id: string; type?: string; title?: string; songId?: string };
export type Show = { id: string; name: string; band?: string; items: ItemRepertorio[] };
export type Repertorio = { songs: Musica[]; setlists: Show[]; salvoEm?: string };

const semAcento = (t: string) => t.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

/** A música combina com o que foi digitado na busca (título, artista ou tom, sem acento)? */
export function combina(m: Musica, busca: string): boolean {
  const b = semAcento(busca.trim());
  if (!b) return true;
  return semAcento(`${m.title} ${m.artist} ${m.key}`).includes(b);
}
