const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  getStatus:     ()  => ipcRenderer.send('get-status'),
  fecharJanela:  ()  => ipcRenderer.send('fechar-janela'),
  sairApp:       ()  => ipcRenderer.send('sair-app'),
  abrirPasta:    ()  => ipcRenderer.send('abrir-pasta'),
  onStatus: (cb) => ipcRenderer.on('status-update', (_, data) => cb(data)),
});