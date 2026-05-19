/**
 * main.js — Electron main process
 * System tray + janela de status + daemon de impressão
 */

const { app, BrowserWindow, Tray, Menu, nativeImage, ipcMain, shell } = require('electron');
const path = require('path');
const fs = require('fs');
function migrarConfigs() {
  const arquivos = [
    'printer.config.json',
    'service-account.json'
  ];

  for (const nome of arquivos) {
    const destino = path.join(USER_DATA_DIR, nome);

    if (fs.existsSync(destino)) continue;

    const origem = path.join(process.resourcesPath, nome);

    if (fs.existsSync(origem)) {
      fs.copyFileSync(origem, destino);
      console.log(`[COPIADO] ${nome}`);
    } else {
      console.log(`[NAO ENCONTRADO] ${origem}`);
    }
  }
}

const CONFIG_FILE = path.join(app.getPath('userData'), 'printer.config.json');
const SA_FILE = path.join(app.getPath('userData'), 'service-account.json');

// Arquivos graváveis ficam em ~/.config/impressora-cantina/
const USER_DATA_DIR = app.getPath('userData');
const PRINTED_FILE = path.join(USER_DATA_DIR, 'printed.json');

// Garante que a pasta existe
fs.mkdirSync(USER_DATA_DIR, { recursive: true });

// ─── Estado global ────────────────────────────────────────────
let tray = null;
let win = null;
let daemonStatus = 'iniciando';
let daemonMsg = 'Iniciando...';
let pedidosCount = 0;
let daemon = null;

// ─── Evita múltiplas instâncias ───────────────────────────────
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) { app.quit(); process.exit(0); }
app.on('second-instance', () => { if (win) { win.show(); win.focus(); } });

// ─── Cria janela principal ────────────────────────────────────
function criarJanela() {
  win = new BrowserWindow({
    width: 630,
    height: 780,
    resizable: false,
    show: false,
    frame: false,
    skipTaskbar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
    icon: path.join(__dirname, 'assets', 'icon.png'),
  });

  win.loadFile(path.join(__dirname, 'index.html'));
  win.on('blur', () => win.hide());
  
  let quitting = false;

  app.on('before-quit', () => {
    quitting = true;
  });

  win.on('close', (e) => {
    if (!quitting) {
      e.preventDefault();
      win.hide();
    }
  });

  app.on('window-all-closed', () => {
    // mantém rodando na tray
  });
}

// ─── Cria tray ────────────────────────────────────────────────
function criarTray() {
  const iconPath = path.join(__dirname, 'assets', 'icon.png');
  const img = nativeImage.createFromPath(iconPath).resize({ width: 16, height: 16 });
  tray = new Tray(img);
  tray.setToolTip('Impressora Cantina');
  atualizarTray();
  tray.on('click', () => toggleJanela());
  tray.on('double-click', () => toggleJanela());
}

function atualizarTray() {
  const emoji = daemonStatus === 'ativo' ? '🟢' : daemonStatus === 'erro' ? '🔴' : '🟡';
  tray.setToolTip(`Impressora Cantina — ${emoji} ${daemonMsg}`);
  const menu = Menu.buildFromTemplate([
    { label: `Status: ${daemonMsg}`, enabled: false },
    { label: `Pedidos impressos: ${pedidosCount}`, enabled: false },
    { type: 'separator' },
    { label: 'Abrir painel', click: () => toggleJanela() },
    { type: 'separator' },
    { label: 'Sair', click: () => app.quit() },
  ]);
  tray.setContextMenu(menu);
}

function toggleJanela() {
  if (!win) return;
  if (win.isVisible()) {
    win.hide();
  } else {
    const { screen } = require('electron');
    const { width, height } = screen.getPrimaryDisplay().workAreaSize;
    win.setPosition(width - 440, height - 540);
    win.show();
    win.focus();
    enviarStatus();
  }
}

// ─── Status → renderer ───────────────────────────────────────
function enviarStatus() {
  if (win && !win.isDestroyed()) {
    win.webContents.send('status-update', {
      status: daemonStatus,
      msg: daemonMsg,
      count: pedidosCount,
      config: fs.existsSync(CONFIG_FILE)
        ? JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'))
        : null,
    });
  }
}

function setStatus(status, msg) {
  daemonStatus = status;
  daemonMsg = msg;
  atualizarTray();
  enviarStatus();
  console.log(`[${status.toUpperCase()}] ${msg}`);
}

// ─── Daemon ───────────────────────────────────────────────────
async function iniciarDaemon() {
  setStatus('iniciando', 'Verificando configurações...');

  if (!fs.existsSync(CONFIG_FILE)) {
    setStatus('erro', 'printer.config.json não encontrado');
    return;
  }
  if (!fs.existsSync(SA_FILE)) {
    setStatus('erro', 'service-account.json não encontrado');
    return;
  }

  try {
    daemon = require('./daemon');
    await daemon.iniciar({
      configFile: CONFIG_FILE,
      saFile: SA_FILE,
      printedFile: PRINTED_FILE,   // << gravável em userData
      onStatus: (status, msg) => setStatus(status, msg),
      onPedidoImpresso: () => { pedidosCount++; enviarStatus(); },
    });
  } catch (err) {
    setStatus('erro', err.message);
  }
}

// ─── IPC ─────────────────────────────────────────────────────
ipcMain.on('get-status', () => enviarStatus());
ipcMain.on('fechar-janela', () => win && win.hide());
ipcMain.on('sair-app', () => app.exit(0));
ipcMain.on('abrir-pasta', () => shell.openPath(USER_DATA_DIR));

// ─── App lifecycle ────────────────────────────────────────────
app.whenReady().then(() => {
  app.setAppUserModelId('com.cantina.impressora');

  migrarConfigs();

  criarJanela();
  criarTray();
  iniciarDaemon();

  setTimeout(() => toggleJanela(), 1500);
});

app.on('window-all-closed', (e) => e.preventDefault());