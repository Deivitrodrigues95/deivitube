// Faz na nuvem o trabalho pesado do primeiro vídeo do DEIVIT TUBE: o "player preprocessado"
// dos dois decifradores de links do SmartTube (java\src\com\priv8\tube\PlayerPronto.java).
// Roda os mesmos scripts do APK (pasta nsigsolver) num V8 limpo, como o app faz.
//
// Uso: node player_pronto.js <pasta nsigsolver> <saida.json.gz> [anterior.json.gz]
//   sai com código 0 e sem gravar nada quando o anterior já é do mesmo player e dos mesmos scripts.
"use strict";
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const zlib = require("zlib");

// mesmo navegador do app na página da TV (DefaultHeaders.APP_USER_AGENT)
const UA = "Mozilla/5.0 (Linux armeabi-v7a; Android 7.1.2; Fire OS 6.0) Cobalt/22.lts.3.306369-gold " +
  "(unlike Gecko) v8/8.8.278.8-jit gles Starboard/13, Amazon_ATV_mediatek8695_2019/NS6294 " +
  "(Amazon, AFTMM, Wireless) com.amazon.firetv.youtube/22.3.r2.v66.0";
const LIBS = ["polyfill.js", "meriyah-6.1.4.min.js", "astring-1.9.0.min.js"];
const TESTE_N = "5cNpZqIJ7ixNqU68Y7S"; // o mesmo do TclPlayerDataExtractor.checkSigData

// secao/chave = as do CacheService do app; solver = arquivo cujo SHA-1 o app confere
const DECIFRADORES = [
  {
    secao: "challenge-solver",
    arquivo: "tv-player-es6.vflset/tv-player-es6.js",
    solver: "yt.solver.core.js",
    chamar: (rt, entrada) => rt("jsc", entrada),
    entrada: (player) => ({ type: "player", player, requests: [{ type: "n", challenges: [TESTE_N] }], output_preprocessed: true }),
    reentrada: (pronto) => ({ type: "preprocessed", preprocessed_player: pronto, requests: [{ type: "n", challenges: [TESTE_N] }] }),
    resultado: (saida) => saida.responses && saida.responses[0] && saida.responses[0].data && saida.responses[0].data[TESTE_N],
  },
  {
    secao: "tcl-challenge-solver",
    arquivo: "tv-player-ias-tcl.vflset/tv-player-ias-tcl.js",
    solver: "tcl.solver.js",
    chamar: (rt, entrada) => rt("tclSolver", entrada),
    entrada: (player) => ({ type: "player", player, challenges: [desafioTcl()], output_preprocessed: true }),
    reentrada: (pronto) => ({ type: "preprocessed", preprocessed_player: pronto, challenges: [desafioTcl()] }),
    resultado: (saida) => saida.results && saida.results[desafioTcl()],
  },
];

function desafioTcl() {
  return "https://www.youtube.com/videoplayback?n=" + TESTE_N;
}

function sha1(texto) {
  return crypto.createHash("sha1").update(texto, "utf8").digest("hex");
}

async function baixar(url, cabecalhos) {
  const r = await fetch(url, { headers: cabecalhos || {} });
  if (!r.ok) throw new Error(`HTTP ${r.status} em ${url}`);
  return r.text();
}

/** Igual ao app: libs + solver no mesmo V8 e JSON.stringify(funcao(entrada)). */
function runtime(pasta, solver) {
  const codigo = LIBS.concat([solver]).map((f) => fs.readFileSync(path.join(pasta, f), "utf8")).join("\n");
  const ctx = vm.createContext({});
  vm.runInContext(codigo + "\n\"\";", ctx, { filename: solver });
  return (funcao, entrada) => {
    ctx.__entrada = JSON.stringify(entrada);
    return JSON.parse(vm.runInContext(`JSON.stringify(${funcao}(JSON.parse(__entrada)))`, ctx));
  };
}

async function main() {
  const [pasta, saida, anterior] = process.argv.slice(2);
  if (!pasta || !saida) throw new Error("uso: node player_pronto.js <pasta nsigsolver> <saida.json.gz> [anterior.json.gz]");

  const pagina = await baixar("https://www.youtube.com/tv", { "User-Agent": UA });
  const m = pagina.match(/\/s\/player\/([0-9A-Za-z_-]+)\//);
  if (!m) throw new Error("player não achado na página da TV");
  const hash = m[1];
  const shas = Object.fromEntries(DECIFRADORES.map((d) => [d.solver, sha1(fs.readFileSync(path.join(pasta, d.solver), "utf8"))]));
  console.log(`player ${hash}`);

  if (anterior && fs.existsSync(anterior)) {
    try {
      const velho = JSON.parse(zlib.gunzipSync(fs.readFileSync(anterior)).toString("utf8"));
      if (velho.hash === hash && JSON.stringify(velho.solvers) === JSON.stringify(shas)) {
        console.log("já publicado para este player: nada a fazer");
        return;
      }
    } catch (e) {
      console.log("anterior ilegível: gera de novo");
    }
  }

  const itens = [];
  for (const d of DECIFRADORES) {
    const url = `https://www.youtube.com/s/player/${hash}/${d.arquivo}`;
    const player = await baixar(url, { "User-Agent": UA });
    const rt = runtime(pasta, d.solver);
    const t0 = Date.now();
    const cru = d.chamar(rt, d.entrada(player));
    if (cru.type !== "result" || !cru.preprocessed_player) throw new Error(`${d.secao}: ${cru.error || "sem preprocessed_player"}`);
    // conferência: o pronto tem de dar a mesma resposta que o player inteiro, num V8 novo
    const esperado = d.resultado(cru);
    const conferido = d.resultado(d.chamar(runtime(pasta, d.solver), d.reentrada(cru.preprocessed_player)));
    if (!esperado || esperado === TESTE_N || conferido !== esperado) {
      throw new Error(`${d.secao}: conferência falhou (${esperado} x ${conferido})`);
    }
    console.log(`${d.secao}: ${(player.length / 1e6).toFixed(1)} MB -> ${(cru.preprocessed_player.length / 1e6).toFixed(1)} MB em ${Date.now() - t0} ms, n ok`);
    itens.push({ secao: d.secao, chave: "player:" + url, solver_sha1: shas[d.solver], codigo: cru.preprocessed_player });
  }

  const json = JSON.stringify({ hash, gerado: new Date().toISOString(), solvers: shas, itens });
  fs.writeFileSync(saida, zlib.gzipSync(json, { level: 9 }));
  console.log(`gravado ${saida}: ${(fs.statSync(saida).size / 1e6).toFixed(2)} MB`);
}

main().catch((e) => {
  console.error("ERRO: " + (e && e.stack || e));
  process.exit(1);
});
