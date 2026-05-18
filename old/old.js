/**
 * ============================================================
 *  Impressora Térmica Mobile — ESC/POS direto via SerialPort
 * ============================================================
 *  npm install serialport
 *  sudo $(which node) index.js
 * ============================================================
 */

const { SerialPort } = require('serialport');

const BLUETOOTH_PORT = '/dev/rfcomm0';
const BAUD_RATE      = 9600;
const PAPER_WIDTH    = 32; // 32 para 58mm | 48 para 80mm

// ─── Comandos ESC/POS ────────────────────────────────────────
const ESC = 0x1B;
const GS  = 0x1D;

const CMD = {
  INIT:         Buffer.from([ESC, 0x40]),
  ALIGN_LEFT:   Buffer.from([ESC, 0x61, 0x00]),
  ALIGN_CENTER: Buffer.from([ESC, 0x61, 0x01]),
  ALIGN_RIGHT:  Buffer.from([ESC, 0x61, 0x02]),
  BOLD_ON:      Buffer.from([ESC, 0x45, 0x01]),
  BOLD_OFF:     Buffer.from([ESC, 0x45, 0x00]),
  DOUBLE_SIZE:  Buffer.from([GS,  0x21, 0x11]),
  NORMAL_SIZE:  Buffer.from([GS,  0x21, 0x00]),
  CUT:          Buffer.from([GS,  0x56, 0x41, 0x10]),
  LF:           Buffer.from([0x0A]),
};

function txt(str) {
  return Buffer.from(str + '\n', 'latin1');
}

function linha(char = '-') {
  return txt(char.repeat(PAPER_WIDTH));
}

function colunas(esq, dir, largura = PAPER_WIDTH) {
  const espaco = largura - esq.length - dir.length;
  return txt(esq + ' '.repeat(Math.max(1, espaco)) + dir);
}

function montarRecibo() {
  const partes = [];
  const add = (...buffers) => partes.push(...buffers);

  const itens = [
    { nome: 'X-Burguer',    qtd: 1, valor: 25.90 },
    { nome: 'Batata Frita', qtd: 2, valor: 12.50 },
    { nome: 'Coca-Cola 2L', qtd: 1, valor:  9.90 },
  ];
  const total = itens.reduce((s, i) => s + i.qtd * i.valor, 0);
  const agora = new Date().toLocaleString('pt-BR');

  add(CMD.INIT);
  add(CMD.ALIGN_CENTER);
  add(CMD.BOLD_ON, CMD.DOUBLE_SIZE);
  add(txt('MINHA EMPRESA'));
  add(CMD.NORMAL_SIZE, CMD.BOLD_OFF);
  add(txt('CNPJ: 00.000.000/0001-00'));
  add(txt('Rua Exemplo, 123 - SP'));
  add(txt('Tel: (16) 99999-9999'));
  add(linha());

  add(CMD.ALIGN_LEFT);
  add(txt(`Data: ${agora}`));
  add(txt('Pedido: #00042'));
  add(txt('Atendente: Joao'));
  add(linha());

  add(CMD.BOLD_ON);
  add(txt('ITEM             QTD  VALOR'));
  add(CMD.BOLD_OFF);
  add(linha());

  for (const item of itens) {
    const subtotal = `R$${(item.qtd * item.valor).toFixed(2)}`;
    const qtd = `${item.qtd}x`;
    const espaco = PAPER_WIDTH - item.nome.length - qtd.length - subtotal.length - 2;
    add(txt(`${item.nome}${' '.repeat(Math.max(1, espaco))}${qtd} ${subtotal}`));
  }

  add(linha());
  add(CMD.BOLD_ON);
  add(colunas('TOTAL:', `R$${total.toFixed(2)}`));
  add(CMD.BOLD_OFF);
  add(colunas('PAGAMENTO:', 'Dinheiro'));
  add(colunas('TROCO:', 'R$0,00'));
  add(linha());

  add(CMD.ALIGN_CENTER);
  add(txt('Obrigado pela preferencia!'));
  add(txt('Volte sempre :)'));
  add(CMD.LF, CMD.LF, CMD.LF);
  add(CMD.CUT);

  return Buffer.concat(partes);
}

async function imprimir() {
  const port = new SerialPort({ path: BLUETOOTH_PORT, baudRate: BAUD_RATE, autoOpen: false });

  await new Promise((res, rej) => port.open(err => err ? rej(err) : res()));
  console.log(`✅ Porta aberta: ${BLUETOOTH_PORT}`);

  const buffer = montarRecibo();

  await new Promise((res, rej) => port.write(buffer, err => err ? rej(err) : res()));
  await new Promise((res, rej) => port.drain(err => err ? rej(err) : res()));
  console.log('✅ Dados enviados!');

  await new Promise(res => port.close(res));
  console.log('🔌 Porta fechada.');
}

(async () => {
  try {
    console.log('🔵 Conectando e imprimindo...');
    await imprimir();
    console.log('✅ Impressão concluída!');
  } catch (err) {
    console.error('❌ ERRO:', err.message || err);
    process.exit(1);
  }
})();