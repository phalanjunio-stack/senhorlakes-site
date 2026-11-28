/* ──────────────────────────────────────────────────────────
   GERA O QUE O SERVIDOR PRECISA GUARDAR DA SUA SENHA

   Rode assim, no terminal, dentro da pasta do site:

     node scripts/gerar-senha.mjs

   Ele pede a senha, e devolve duas linhas para você colar nas
   configurações da Cloudflare.

   A senha em si não sai daqui: o que ele imprime é o resultado de uma
   conta que só funciona num sentido. Dá para conferir se uma senha bate
   com aquele resultado, mas não dá para voltar dele até a senha. Por
   isso nem eu, nem quem olhar o servidor, nem quem roubar o banco um
   dia, descobre o que você digitou.

   Não passe a senha como argumento do comando — ela ficaria guardada no
   histórico do terminal.
   ────────────────────────────────────────────────────────── */

import { pbkdf2Sync, randomBytes } from "node:crypto";
import { createInterface } from "node:readline";

/* Quantas vezes a conta é repetida antes de virar o resultado final.
   Quanto mais voltas, mais caro fica para alguém testar senha por senha
   — e mais caro também para o servidor conferir a sua. Este número é o
   ponto onde a conferência ainda cabe no tempo de processamento que a
   Cloudflare dá de graça por requisição. */
const VOLTAS = 100_000;

function perguntar(pergunta) {
  const leitor = createInterface({ input: process.stdin, output: process.stdout });
  return new Promise((resolve) => leitor.question(pergunta, (resposta) => {
    leitor.close();
    resolve(resposta);
  }));
}

/* Sem teclado ligado na entrada, a pergunta abaixo recebe vazio e o
   script reclamaria de "senha curta" — mensagem que manda a pessoa para
   o lado errado. Melhor dizer o que realmente aconteceu. */
if (!process.stdin.isTTY) {
  console.error(`
Este script precisa ser digitado num terminal, porque ele faz uma
pergunta e espera você responder.

No Windows: abra o Terminal, vá até a pasta do site e rode

  node scripts/gerar-senha.mjs
`);
  process.exit(1);
}

/* node scripts/gerar-senha.mjs --banda
   Gera só a senha da banda (aba Cifras do site, programa e celular). */
const BANDA = process.argv.includes("--banda");

const senha = (
  await perguntar(BANDA ? "Senha da banda (aba Cifras): " : "Senha que você quer usar no painel: ")
).trim();

if (senha.length < (BANDA ? 6 : 10)) {
  console.error(
    BANDA
      ? "\nCurta demais. Use pelo menos 6 caracteres.\n"
      : "\nCurta demais. Use pelo menos 10 caracteres — essa senha abre o site inteiro.\n",
  );
  process.exit(1);
}

const sal = randomBytes(16);
const hash = pbkdf2Sync(senha, sal, VOLTAS, 32, "sha256");

if (BANDA) {
  console.log(`
Cole este valor na Cloudflare, em Settings → Variables and Secrets,
como "Secret" (não como "Text"):

BANDA_SENHA_HASH
pbkdf2$${VOLTAS}$${sal.toString("base64")}$${hash.toString("base64")}

Passe a senha para a banda. Trocar este valor depois desconecta todo mundo
(site, programa e celulares) até entrarem com a senha nova.
`);
  process.exit(0);
}

console.log(`
Cole estes dois valores na Cloudflare, em Settings → Variables and Secrets.
Os dois entram como "Secret" (não como "Text"):

ADMIN_SENHA_HASH
pbkdf2$${VOLTAS}$${sal.toString("base64")}$${hash.toString("base64")}

SESSAO_SEGREDO
${randomBytes(32).toString("base64")}

Guarde a senha num lugar seguro. Não dá para recuperá-la a partir disso
aí — se esquecer, o caminho é gerar outra e trocar o valor lá.
`);
