# Impressora Cantina — App

## Estrutura
```
app/
├── src/
│   ├── main.js       ← Electron main (tray + janela)
│   ├── daemon.js     ← Firestore listener + impressão
│   ├── preload.js    ← Bridge segura main ↔ renderer
│   ├── index.html    ← UI da janela de status
│   └── assets/
│       ├── icon.png  ← Ícone 256x256 (você fornece)
│       └── icon.ico  ← Ícone Windows (você fornece)
├── serviceAccount.json   ← Chave Firebase (você coloca)
├── printer.config.json   ← Config da impressora (gerado pelo setup.js)
└── package.json
```

## Como usar

### 1. Instalar dependências
```bash
cd app
npm install
```

### 2. Colocar os arquivos necessários na pasta app/
- `serviceAccount.json` → baixe no Firebase Console
- `printer.config.json` → gerado pelo setup.js (pasta pai)
- `src/assets/icon.png` → ícone 256×256px PNG
- `src/assets/icon.ico` → ícone Windows (para build)

### 3. Testar localmente
```bash
npm start
```

### 4. Compilar

**Linux (AppImage):**
```bash
npm run build:linux
# Gera: dist/Impressora Cantina-1.0.0.AppImage
```

**Windows (.exe installer):**
```bash
npm run build:win
# Gera: dist/Impressora Cantina Setup 1.0.0.exe
```

**Ambos:**
```bash
npm run build:all
```

## Ícone
Você pode gerar um ícone rapidamente em:
- https://www.favicon.io (PNG → ICO)
- https://cloudconvert.com/svg-to-png

Tamanhos necessários:
- `icon.png` → 256×256 ou 512×512
- `icon.ico` → multi-size (16,32,48,256) para Windows

## Observação sobre permissão serial (Linux)
Se o AppImage não conseguir abrir a porta serial, adicione o usuário ao grupo dialout:
```bash
sudo usermod -a -G dialout $USER
# Reinicie a sessão
```