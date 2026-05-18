/**
 * daemon.js — Lógica do daemon (Firestore + impressão)
 * Roda no processo principal do Electron
 */

const { execSync } = require('child_process');
const { SerialPort } = require('serialport');
const admin = require('firebase-admin');
const fs    = require('fs');

let onStatus          = () => {};
let onPedidoImpresso  = () => {};
let config            = {};
let imprimidos        = new Set();
let printedFile       = '';
let filaOcupada       = false;
const fila            = [];
let db                = null;

// ─── ESC/POS helpers ─────────────────────────────────────────
const ESC = 0x1B, GS = 0x1D;
const CMD = {
  INIT:         Buffer.from([ESC, 0x40]),
  ALIGN_LEFT:   Buffer.from([ESC, 0x61, 0x00]),
  ALIGN_CENTER: Buffer.from([ESC, 0x61, 0x01]),
  BOLD_ON:      Buffer.from([ESC, 0x45, 0x01]),
  BOLD_OFF:     Buffer.from([ESC, 0x45, 0x00]),
  DOUBLE_SIZE:  Buffer.from([GS,  0x21, 0x11]),
  NORMAL_SIZE:  Buffer.from([GS,  0x21, 0x00]),
  CUT:          Buffer.from([GS,  0x56, 0x41, 0x10]),
  LF:           Buffer.from([0x0A]),
};

function txt(str) {
  const s = str
    .replace(/[çÇ]/g, c => c === 'ç' ? 'c' : 'C')
    .replace(/[áàãâä]/g, 'a').replace(/[ÁÀÃÂÄ]/g, 'A')
    .replace(/[éèêë]/g, 'e').replace(/[ÉÈÊË]/g, 'E')
    .replace(/[íìîï]/g, 'i').replace(/[ÍÌÎÏ]/g, 'I')
    .replace(/[óòõôö]/g, 'o').replace(/[ÓÒÕÔÖ]/g, 'O')
    .replace(/[úùûü]/g, 'u').replace(/[ÚÙÛÜ]/g, 'U')
    .replace(/[^\x20-\x7E]/g, '?');
  return Buffer.from(s + '\n', 'ascii');
}

function ln(w, c = '-') { return txt(c.repeat(w)); }
function col2(a, b, w) {
  return txt(a + ' '.repeat(Math.max(1, w - a.length - b.length)) + b);
}
function formatarData(ts) {
  try {
    const sec = ts._seconds || ts.seconds || ts;
    return (sec ? new Date(sec * 1000) : new Date(ts))
      .toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' });
  } catch (_) { return new Date().toLocaleString('pt-BR'); }
}

function montarRecibo(pedido, W = 32) {
  const P = [], add = (...b) => P.push(...b);
  const { id, items = [], total = 0, status, createdAt, mp = {} } = pedido;
  const totalPago = mp.totalPaid || total;
  const metodo    = mp.pixQrCode ? 'PIX' : 'Dinheiro';

  add(CMD.INIT, CMD.ALIGN_CENTER, CMD.BOLD_ON, CMD.DOUBLE_SIZE);
  add(txt('MEU NEGOCIO'));
  add(CMD.NORMAL_SIZE, CMD.BOLD_OFF);
  add(txt('CNPJ: 00.000.000/0001-00'));
  add(txt('Rua Exemplo, 123 - SP'));
  add(txt('Tel: (16) 99999-9999'));
  add(ln(W));

  add(CMD.ALIGN_LEFT);
  add(txt(`Data: ${formatarData(createdAt)}`));
  add(txt(`Pedido: #${(id || '').substring(0, 8).toUpperCase()}`));
  add(txt(`Status: ${status === 'paid' ? 'PAGO' : status}`));
  add(ln(W));

  add(CMD.BOLD_ON);
  add(txt('ITEM              QTD  TOTAL'));
  add(CMD.BOLD_OFF);
  add(ln(W));

  for (const item of items) {
    const { title = 'Item', quantity = 1, total_amount = 0, unit_price = 0, detailsSelected = {} } = item;
    const sub = `R$${Number(total_amount).toFixed(2)}`;
    const qtd = `${quantity}x`;
    const nome = title.substring(0, 16);
    add(txt(`${nome}${' '.repeat(Math.max(1, W - nome.length - qtd.length - sub.length - 2))}${qtd} ${sub}`));
    for (const vals of Object.values(detailsSelected))
      if (Array.isArray(vals) && vals.length) add(txt(`  + ${vals.join(', ')}`));
    if (quantity > 1) add(txt(`  un: R$${Number(unit_price).toFixed(2)}`));
  }

  add(ln(W));
  add(CMD.BOLD_ON);
  add(col2('TOTAL:', `R$${Number(totalPago).toFixed(2)}`, W));
  add(CMD.BOLD_OFF);
  add(col2('PAGAMENTO:', metodo, W));

  if (mp.pixQrCode) {
    add(ln(W), CMD.ALIGN_CENTER, txt('--- PIX ---'));
    const pix = mp.pixQrCode;
    for (let i = 0; i < Math.min(pix.length, W * 3); i += W)
      add(txt(pix.substring(i, i + W)));
  }

  add(ln(W), CMD.ALIGN_CENTER);
  add(txt('Obrigado pela preferencia!'));
  add(txt('Volte sempre :)'));
  add(CMD.LF, CMD.LF, CMD.LF, CMD.CUT);
  return Buffer.concat(P);
}

// ─── Bluetooth / Serial ───────────────────────────────────────
function reconectarRfcomm(mac) {
  if (!mac || process.platform !== 'linux') return;
  try {
    execSync(`sudo rfcomm release 0 2>/dev/null || true`);
    execSync(`sleep 1`);
    execSync(`sudo rfcomm bind 0 ${mac}`);
  } catch (_) {}
}

async function abrirPorta(port, baudRate, mac, tentativas = 4) {
  for (let i = 1; i <= tentativas; i++) {
    reconectarRfcomm(mac);
    await new Promise(r => setTimeout(r, 1500));
    try {
      const sp = new SerialPort({ path: port, baudRate, autoOpen: false });
      sp.on('error', () => {});
      await new Promise((res, rej) => sp.open(err => err ? rej(err) : res()));
      return sp;
    } catch (err) {
      if (i === tentativas) throw err;
      await new Promise(r => setTimeout(r, 2000 * i));
    }
  }
}

async function imprimirPedido(pedido) {
  const { port, baudRate = 9600, paperWidth = 32, mac } = config;
  const sp = await abrirPorta(port, baudRate, mac);
  try {
    const buf = montarRecibo(pedido, paperWidth);
    await new Promise((res, rej) => sp.write(buf, err => err ? rej(err) : res()));
    await new Promise((res, rej) => sp.drain(err => err ? rej(err) : res()));
  } finally {
    await new Promise(res => sp.close(() => res()));
  }
}

// ─── Fila ─────────────────────────────────────────────────────
function marcarImpresso(id) {
  imprimidos.add(id);
  fs.writeFileSync(printedFile, JSON.stringify([...imprimidos]));
}

async function processarFila() {
  if (filaOcupada || fila.length === 0) return;
  filaOcupada = true;
  const pedido = fila.shift();
  try {
    onStatus('ativo', `Imprimindo pedido #${pedido.id.substring(0, 6)}...`);
    await imprimirPedido(pedido);
    marcarImpresso(pedido.id);
    onPedidoImpresso();
    onStatus('ativo', `Aguardando pedidos...`);
  } catch (err) {
    onStatus('erro', `Falha: ${err.message}`);
    setTimeout(() => {
      fila.unshift(pedido);
      filaOcupada = false;
      onStatus('ativo', 'Aguardando pedidos...');
      processarFila();
    }, 10000);
    return;
  }
  filaOcupada = false;
  if (fila.length > 0) processarFila();
}

function enfileirar(pedido) {
  if (imprimidos.has(pedido.id)) return;
  if (fila.find(p => p.id === pedido.id)) return;
  fila.push(pedido);
  processarFila();
}

// ─── Listener Firestore ───────────────────────────────────────
function iniciarListener() {
  const query = db.collection('orders')
    .where('status', '==', 'paid')
    .orderBy('createdAt', 'desc')
    .limit(50);

  const unsub = query.onSnapshot(
    snapshot => {
      snapshot.docChanges().forEach(change => {
        if (change.type === 'added' || change.type === 'modified') {
          const pedido = { id: change.doc.id, ...change.doc.data() };
          if (pedido.status === 'paid') enfileirar(pedido);
        }
      });
    },
    err => {
      onStatus('erro', `Firestore: ${err.message}`);
      setTimeout(() => iniciarListener(), 5000);
      unsub();
    }
  );

  setTimeout(() => { unsub(); iniciarListener(); }, 30 * 60 * 1000);
}

// ─── Inicialização pública ────────────────────────────────────
async function iniciar(opts) {
  onStatus         = opts.onStatus;
  onPedidoImpresso = opts.onPedidoImpresso;
  printedFile      = opts.printedFile;

  config = JSON.parse(fs.readFileSync(opts.configFile, 'utf8'));

  imprimidos = new Set(
    fs.existsSync(printedFile) ? JSON.parse(fs.readFileSync(printedFile, 'utf8')) : []
  );

  // Inicia Firebase
  if (!admin.apps.length) {
    admin.initializeApp({ credential: admin.credential.cert(require(opts.saFile)) });
  }
  db = admin.firestore();

  onStatus('ativo', 'Aguardando pedidos...');
  iniciarListener();
}

module.exports = { iniciar };