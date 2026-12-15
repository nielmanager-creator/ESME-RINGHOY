LUX VOICE CHAT ROOM — FLY.IO DEPLOYMENT PACKAGE
================================================
1. Install flyctl if needed:
   - Windows (PowerShell): pwsh -Command "iwr https://fly.io/install.ps1 -useb | iex"
   - Mac/Linux/Termux: curl -L https://fly.io/install.sh | sh

2. Unzip this folder and open a terminal inside it, then run:
   fly auth login
   fly launch --copy-config --no-deploy
   fly deploy

3. Your app will go live at:
   https://<your-app-name>.fly.dev
   (Singapore 'sin' region pre-selected for low-latency Philippines access, with HTTPS & Firebase RTDB live sync enabled.)
