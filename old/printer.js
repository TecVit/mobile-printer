/**
 * printer.js — Módulo de impressão ESC/POS
 */

const { SerialPort } = require('serialport');
const fs   = require('fs');
const path = require('path');
const { execSync } = require('child_process');

const CONFIG_FILE = path.join(__dirname, 'printer.config.json');

const ESC = 0x1B;
const GS  = 0x1D;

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

function txt(str, width) {
  const sanitized = str
    .replace(/[çÇ]/g, c => c === 'ç' ? 'c' : 'C')
    .replace(/[áàãâä]/g, 'a').replace(/[ÁÀÃÂÄ]/g, 'A')
    .replace(/[éèêë]/g, 'e').replace(/[ÉÈÊË]/g, 'E')
    .replace(/[íìîï]/g, 'i').replace(/[ÍÌÎÏ]/g, 'I')
    .replace(/[óòõôö]/g, 'o').replace(/[ÓÒÕÔÖ]/g, 'O')
    .replace(/[úùûü]/g, 'u').replace(/[ÚÙÛÜ]/g, 'U')
    .replace(/[^\x20-\x7E]/g, '?');
  return Buffer.from(sanitized + '\n', 'ascii');
}

function linha(char = '-', width = 32) {
  return txt(char.repeat(width), width);
}

function colunas2(esq, dir, width = 32) {
  const espaco = width - esq.length - dir.length;
  return txt(esq + ' '.repeat(Math.max(1, espaco)) + dir, width);
}

function formatarData(timestamp) {
  try {
    const seconds = timestamp._seconds || timestamp.seconds || timestamp;
    const date = seconds ? new Date(seconds * 1000) : new Date(timestamp);
    return date.toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' });
  } catch (_) {
    return new Date().toLocaleString('pt-BR');
  }
}

function montarRecibo(pedido, paperWidth = 32) {
  const partes = [];
  const add    = (...buffers) => partes.push(...buffers);
  const ln     = (c) => linha(c, paperWidth);

  const { id, items = [], total = 0, status, createdAt, mp = {} } = pedido;

  const dataFormatada = formatarData(createdAt);
  const totalPago     = mp.totalPaid || total;
  const metodoPag     = mp.pixQrCode ? 'PIX' : 'Dinheiro';

  add(CMD.INIT);
  add(CMD.ALIGN_CENTER);
  add(CMD.BOLD_ON, CMD.DOUBLE_SIZE);
  add(txt('Cantina IFSP', paperWidth));
  add(CMD.NORMAL_SIZE, CMD.BOLD_OFF);
  add(txt('CNPJ: 10.882.594/0020-28', paperWidth));
  add(txt('R. Doutor Aldo Benedito Pierri', paperWidth));
  add(txt('Tel: (16) 99641-0838', paperWidth));
  add(ln());

  add(CMD.ALIGN_LEFT);
  add(txt(`Data: ${dataFormatada}`, paperWidth));
  add(txt(`Pedido: #${id ? id.substring(0, 8).toUpperCase() : '--------'}`, paperWidth));
  add(txt(`Status: ${status === 'paid' ? 'PAGO' : status}`, paperWidth));
  add(ln());

  add(CMD.BOLD_ON);
  add(txt('ITEM              QTD  TOTAL', paperWidth));
  add(CMD.BOLD_OFF);
  add(ln());

  for (const item of items) {
    const { title = 'Item', quantity = 1, total_amount = 0, unit_price = 0, detailsSelected = {} } = item;
    const subtotal     = `R$${Number(total_amount).toFixed(2)}`;
    const qtd          = `${quantity}x`;
    const nomeLimitado = title.substring(0, 16);
    const espaco       = paperWidth - nomeLimitado.length - qtd.length - subtotal.length - 2;
    add(txt(`${nomeLimitado}${' '.repeat(Math.max(1, espaco))}${qtd} ${subtotal}`, paperWidth));

    for (const valores of Object.values(detailsSelected)) {
      if (Array.isArray(valores) && valores.length > 0) {
        add(txt(`  + ${valores.join(', ')}`, paperWidth));
      }
    }
    if (quantity > 1) {
      add(txt(`  un: R$${Number(unit_price).toFixed(2)}`, paperWidth));
    }
  }

  add(ln());
  add(CMD.BOLD_ON);
  add(colunas2('TOTAL:', `R$${Number(totalPago).toFixed(2)}`, paperWidth));
  add(CMD.BOLD_OFF);
  add(colunas2('PAGAMENTO:', metodoPag, paperWidth));

  if (mp.pixQrCode) {
    add(ln());
    add(CMD.ALIGN_CENTER);
    add(txt('--- PIX ---', paperWidth));
    const pix = mp.pixQrCode;
    for (let i = 0; i < Math.min(pix.length, paperWidth * 3); i += paperWidth) {
      add(txt(pix.substring(i, i + paperWidth), paperWidth));
    }
  }

  add(ln());
  add(CMD.ALIGN_CENTER);
  add(txt('Obrigado pela preferencia!', paperWidth));
  add(txt('Volte sempre :)', paperWidth));
  add(CMD.LF);
  add(CMD.CUT);

  return Buffer.concat(partes);
}

// ─── Reconecta rfcomm se necessário (Linux) ───────────────────
function reconectarRfcomm(mac) {
  if (!mac || process.platform !== 'linux') return;
  try {
    execSync(`rfcomm release 0 2>/dev/null || true`);
    execSync(`rfcomm bind 0 ${mac}`);
    console.log('🔗 rfcomm reconectado.');
  } catch (e) {
    console.warn('⚠️  Falha ao reconectar rfcomm:', e.message);
  }
}

// ─── Abre a porta com retry ───────────────────────────────────
async function abrirPorta(port, baudRate, mac, tentativas = 3) {
  for (let i = 1; i <= tentativas; i++) {
    try {
      const serialPort = new SerialPort({ path: port, baudRate, autoOpen: false });

      // Handler de erro no próprio objeto — evita unhandled error event
      serialPort.on('error', (err) => {
        console.error(`⚠️  SerialPort erro interno: ${err.message}`);
      });

      await new Promise((res, rej) => serialPort.open(err => err ? rej(err) : res()));
      return serialPort;
    } catch (err) {
      console.warn(`⚠️  Tentativa ${i}/${tentativas} falhou: ${err.message}`);
      if (i < tentativas) {
        reconectarRfcomm(mac);
        await new Promise(res => setTimeout(res, 2000 * i));
      } else {
        throw err;
      }
    }
  }
}

// ─── Função principal de impressão ────────────────────────────
async function imprimirPedido(pedido) {
  if (!fs.existsSync(CONFIG_FILE)) {
    throw new Error('printer.config.json nao encontrado. Execute: node setup.js');
  }

  const config = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
  const { port, baudRate = 9600, paperWidth = 32, mac } = config;

  const serialPort = await abrirPorta(port, baudRate, mac);

  const buffer = montarRecibo(pedido, paperWidth);

  try {
    await new Promise((res, rej) => serialPort.write(buffer, err => err ? rej(err) : res()));
    await new Promise((res, rej) => serialPort.drain(err => err ? rej(err) : res()));
  } finally {
    // Fecha sempre, mesmo em erro
    await new Promise(res => serialPort.close(() => res()));
  }
}

module.exports = { imprimirPedido };