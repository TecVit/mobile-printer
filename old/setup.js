/**
 * setup.js — Detecta automaticamente a impressora Bluetooth e salva config
 * Compatível com Linux e Windows
 * 
 * node setup.js
 */

const { execSync } = require('child_process');
const { SerialPort } = require('serialport');
const fs   = require('fs');
const path = require('path');
const readline = require('readline');

const CONFIG_FILE = path.join(__dirname, 'printer.config.json');
const isWindows   = process.platform === 'win32';
const isLinux     = process.platform === 'linux';

const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
const ask = (q) => new Promise(res => rl.question(q, res));

// ─── Scan Bluetooth ──────────────────────────────────────────────────────────
async function scanBluetooth() {
  console.log('\n🔍 Escaneando dispositivos Bluetooth...\n');
  const devices = [];

  try {
    if (isLinux) {
      // Tenta hcitool scan (Bluetooth clássico — maioria das impressoras)
      try {
        const out = execSync('timeout 12 hcitool scan 2>/dev/null', { encoding: 'utf8' });
        const lines = out.split('\n').filter(l => l.match(/([0-9A-F]{2}:){5}[0-9A-F]{2}/i));
        for (const line of lines) {
          const [, mac, ...nameParts] = line.trim().split(/\s+/);
          devices.push({ mac, name: nameParts.join(' ') || '(sem nome)' });
        }
      } catch (_) {}

      // Também tenta bluetoothctl para pegar dispositivos já pareados
      try {
        const out = execSync('bluetoothctl devices 2>/dev/null', { encoding: 'utf8' });
        const lines = out.split('\n').filter(l => l.startsWith('Device'));
        for (const line of lines) {
          const parts = line.split(' ');
          const mac   = parts[1];
          const name  = parts.slice(2).join(' ') || '(sem nome)';
          if (mac && !devices.find(d => d.mac === mac)) {
            devices.push({ mac, name });
          }
        }
      } catch (_) {}

    } else if (isWindows) {
      // No Windows usa PowerShell para listar dispositivos BT pareados
      const ps = `
        Add-Type -AssemblyName System.Runtime.WindowsRuntime
        [Windows.Devices.Enumeration.DeviceInformation, Windows.Devices.Enumeration, ContentType = WindowsRuntime] | Out-Null
        $devices = [Windows.Devices.Enumeration.DeviceInformation]::FindAllAsync(
          [Windows.Devices.Bluetooth.BluetoothDevice]::GetDeviceSelectorFromPairingState($true)
        ).GetAwaiter().GetResult()
        $devices | ForEach-Object { $_.Name }
      `;
      // Alternativa simpler: listar portas COM com "Bluetooth" no nome
      const out = execSync('wmic path Win32_PnPEntity where "Name like \'%(COM%)\'" get Name 2>nul', { encoding: 'utf8' });
      const lines = out.split('\n').filter(l => l.toLowerCase().includes('bluetooth') || l.toLowerCase().includes('com'));
      for (const line of lines) {
        const comMatch = line.match(/COM\d+/i);
        if (comMatch) {
          devices.push({ mac: null, name: line.trim(), com: comMatch[0] });
        }
      }
    }
  } catch (err) {
    console.warn('⚠️  Scan automático falhou:', err.message);
  }

  return devices;
}

// ─── Detecta porta serial da impressora ──────────────────────────────────────
async function detectarPorta(macImpressora) {
  if (isWindows) {
    // No Windows a porta COM já vem do scan
    return null;
  }

  // Linux: vincula o MAC à rfcomm0 e retorna a porta
  const porta = '/dev/rfcomm0';
  try {
    console.log(`\n🔗 Vinculando ${macImpressora} → ${porta} ...`);
    execSync(`rfcomm release 0 2>/dev/null || true`);
    execSync(`rfcomm bind 0 ${macImpressora}`);
    console.log(`✅ Porta ${porta} pronta!`);
    return porta;
  } catch (err) {
    throw new Error(`Falha ao vincular rfcomm: ${err.message}\nTente: sudo node setup.js`);
  }
}

// ─── Testa a conexão com a porta ─────────────────────────────────────────────
async function testarPorta(porta, baudRate = 9600) {
  return new Promise((resolve) => {
    const port = new SerialPort({ path: porta, baudRate, autoOpen: false });
    port.open((err) => {
      if (err) { resolve(false); return; }
      // Envia ESC @ (init) como teste
      port.write(Buffer.from([0x1B, 0x40]), () => {
        port.close(() => resolve(true));
      });
    });
    port.on('error', () => resolve(false));
  });
}

// ─── Main ─────────────────────────────────────────────────────────────────────
(async () => {
  console.log('╔══════════════════════════════════════════╗');
  console.log('║   Setup — Impressora Térmica Bluetooth   ║');
  console.log('╚══════════════════════════════════════════╝');

  // Verifica se já existe config salva
  if (fs.existsSync(CONFIG_FILE)) {
    const cfg = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
    console.log(`\n✅ Config existente encontrada:`);
    console.log(`   Porta    : ${cfg.port}`);
    console.log(`   BaudRate : ${cfg.baudRate}`);
    console.log(`   Largura  : ${cfg.paperWidth} chars`);
    const reconfig = await ask('\n🔄 Reconfigurar? (s/N): ');
    if (reconfig.toLowerCase() !== 's') {
      console.log('👍 Mantendo config atual. Execute: node index.js\n');
      rl.close();
      return;
    }
  }

  // Scan
  const devices = await scanBluetooth();

  let macEscolhido = null;
  let portaFinal   = null;

  if (devices.length === 0) {
    console.log('⚠️  Nenhum dispositivo encontrado automaticamente.');
    if (isLinux) {
      console.log('   Dica: ligue a impressora e execute: sudo hcitool scan');
    }
    macEscolhido = await ask('\n📌 Digite o MAC da impressora manualmente (ex: 86:67:7A:C2:97:60): ');
  } else {
    console.log('📡 Dispositivos encontrados:\n');
    devices.forEach((d, i) => {
      if (d.com) {
        console.log(`  [${i + 1}] ${d.name} → ${d.com}`);
      } else {
        console.log(`  [${i + 1}] ${d.name}  |  MAC: ${d.mac}`);
      }
    });

    const escolha = await ask('\n🖨️  Qual é a sua impressora? (número): ');
    const idx = parseInt(escolha) - 1;

    if (devices[idx]) {
      if (devices[idx].com) {
        portaFinal   = devices[idx].com;
        macEscolhido = devices[idx].mac;
      } else {
        macEscolhido = devices[idx].mac;
      }
    } else {
      macEscolhido = await ask('❓ Número inválido. Digite o MAC manualmente: ');
    }
  }

  // Detecta/vincula porta
  if (!portaFinal) {
    portaFinal = isWindows
      ? await ask('\n📌 Digite a porta COM (ex: COM3): ')
      : await detectarPorta(macEscolhido);
  }

  // Pergunta parâmetros
  const baudStr   = await ask(`\n⚙️  BaudRate (Enter = 9600): `);
  const baudRate  = parseInt(baudStr) || 9600;

  const paperStr  = await ask(`📄 Largura do papel: 1=58mm(32 chars)  2=80mm(48 chars) [Enter=1]: `);
  const paperWidth = paperStr === '2' ? 48 : 32;

  // Testa conexão
  console.log(`\n🧪 Testando conexão com ${portaFinal}...`);
  const ok = await testarPorta(portaFinal, baudRate);
  if (ok) {
    console.log('✅ Impressora respondeu!');
  } else {
    console.log('⚠️  Não foi possível confirmar a conexão (pode funcionar mesmo assim).');
  }

  // Salva config
  const config = {
    port: portaFinal,
    mac: macEscolhido,
    baudRate,
    paperWidth,
    printerType: 'EPSON',
  };
  fs.writeFileSync(CONFIG_FILE, JSON.stringify(config, null, 2));
  console.log(`\n💾 Config salva em printer.config.json`);
  console.log(`\n🚀 Tudo pronto! Execute agora:\n   node index.js\n`);

  rl.close();
})();