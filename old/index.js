/**
 * index.js — Loop principal: escuta Firestore e imprime pedidos pagos
 */

const admin              = require('firebase-admin');
const { imprimirPedido } = require('./printer');
const fs                 = require('fs');
const path               = require('path');

const SERVICE_ACCOUNT_PATH  = path.join(__dirname, 'serviceAccount.json');
const FIRESTORE_COLLECTION  = 'orders';

if (!fs.existsSync(SERVICE_ACCOUNT_PATH)) {
  console.error('❌ serviceAccount.json nao encontrado!');
  console.error('   Firebase Console -> Configuracoes -> Contas de servico -> Gerar nova chave');
  process.exit(1);
}

admin.initializeApp({ credential: admin.credential.cert(require(SERVICE_ACCOUNT_PATH)) });
const db = admin.firestore();

// ─── Pedidos já impressos ─────────────────────────────────────
const PRINTED_FILE = path.join(__dirname, 'printed.json');
const imprimidos   = new Set(
  fs.existsSync(PRINTED_FILE) ? JSON.parse(fs.readFileSync(PRINTED_FILE, 'utf8')) : []
);

function marcarImpresso(id) {
  imprimidos.add(id);
  fs.writeFileSync(PRINTED_FILE, JSON.stringify([...imprimidos]));
}

// ─── Fila de impressão ────────────────────────────────────────
let filaOcupada = false;
const fila      = [];

async function processarFila() {
  if (filaOcupada || fila.length === 0) return;
  filaOcupada     = true;
  const pedido    = fila.shift();

  try {
    console.log(`\n🖨️  Imprimindo pedido ${pedido.id}...`);
    await imprimirPedido(pedido);
    marcarImpresso(pedido.id);
    console.log(`✅ Pedido ${pedido.id} impresso!`);
  } catch (err) {
    console.error(`❌ Falha no pedido ${pedido.id}: ${err.message}`);
    console.log(`🔄 Tentando novamente em 10s...`);
    setTimeout(() => {
      fila.unshift(pedido); // volta pro início da fila
      filaOcupada = false;
      processarFila();
    }, 10000);
    return; // não chega no finally abaixo
  }

  filaOcupada = false;
  if (fila.length > 0) processarFila();
}

function enfileirar(pedido) {
  if (imprimidos.has(pedido.id))           return; // já impresso
  if (fila.find(p => p.id === pedido.id)) return; // já na fila
  console.log(`📦 Novo pedido: ${pedido.id}`);
  fila.push(pedido);
  processarFila();
}

// ─── Listener Firestore ───────────────────────────────────────
function iniciarListener() {
  console.log(`\n👂 Ouvindo "${FIRESTORE_COLLECTION}" (status=paid)...`);
  console.log('   Ctrl+C para parar\n');

  const query = db.collection(FIRESTORE_COLLECTION)
    .where('status', '==', 'paid')
    .orderBy('createdAt', 'desc')
    .limit(50);

  const unsubscribe = query.onSnapshot(
    (snapshot) => {
      snapshot.docChanges().forEach((change) => {
        if (change.type === 'added' || change.type === 'modified') {
          const pedido = { id: change.doc.id, ...change.doc.data() };
          enfileirar(pedido);
        }
      });
    },
    (err) => {
      console.error('❌ Erro no listener:', err.message);
      console.log('🔄 Reconectando em 5s...');
      unsubscribe();
      setTimeout(iniciarListener, 5000);
    }
  );

  // Renova listener preventivamente a cada 30min
  setTimeout(() => {
    unsubscribe();
    console.log('\n🔄 Renovando listener...');
    iniciarListener();
  }, 30 * 60 * 1000);
}

// ─── Captura erros globais — evita crash por unhandled rejection ──
process.on('unhandledRejection', (reason) => {
  console.error('⚠️  unhandledRejection:', reason?.message || reason);
});
process.on('uncaughtException', (err) => {
  console.error('⚠️  uncaughtException:', err.message);
  // não encerra — mantém o daemon vivo
});

// ─── Main ─────────────────────────────────────────────────────
console.log('╔══════════════════════════════════════════╗');
console.log('║    Impressora Automatica de Pedidos      ║');
console.log('╚══════════════════════════════════════════╝');

if (!fs.existsSync(path.join(__dirname, 'printer.config.json'))) {
  console.error('❌ Impressora nao configurada. Execute: node setup.js');
  process.exit(1);
}

const cfg = JSON.parse(fs.readFileSync(path.join(__dirname, 'printer.config.json'), 'utf8'));
console.log(`🖨️  Impressora : ${cfg.port} @ ${cfg.baudRate} baud`);
console.log(`📄 Papel      : ${cfg.paperWidth === 48 ? '80mm' : '58mm'} (${cfg.paperWidth} chars)`);
console.log(`🔥 Firebase   : ${require(SERVICE_ACCOUNT_PATH).project_id}`);
console.log(`📦 Collection : ${FIRESTORE_COLLECTION}`);
console.log(`✅ Ja impressos: ${imprimidos.size} pedidos`);

iniciarListener();

process.on('SIGINT', () => {
  console.log('\n\n👋 Encerrando...');
  process.exit(0);
});