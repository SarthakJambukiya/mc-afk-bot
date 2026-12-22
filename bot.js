const http = require('http');
const mineflayer = require('mineflayer');
const util = require('minecraft-server-util');

const CONFIG = {
  host: process.env.MC_HOST || 'mysticvalley668.mcsh.gg',
  port: Number(process.env.MC_PORT || 25565),
  username: process.env.MC_USERNAME || 'solarplay',
  version: process.env.MC_VERSION || false, // false = auto-detect, ya '1.21.1'
  auth: process.env.MC_AUTH || 'offline',     // 'offline' ya 'microsoft'
  checkInterval: 10000,
  antiAfkInterval: 30000
};

let bot = null;
let isConnecting = false;
let antiAfkTimer = null;

// Render ke liye HTTP health-check server
const port = process.env.PORT || 3000;
http.createServer((req, res) => {
  res.writeHead(200, { 'Content-Type': 'text/plain' });
  res.end('MC AFK Bot is running');
}).listen(port, () => {
  console.log(`Keep-alive server listening on port ${port}`);
});

function clearAntiAfk() {
  if (antiAfkTimer) {
    clearInterval(antiAfkTimer);
    antiAfkTimer = null;
  }
}

function getRealPlayerCount() {
  if (!bot || !bot.players) return 0;
  return Object.keys(bot.players).filter((name) => name !== CONFIG.username).length;
}

function startBot() {
  if (bot || isConnecting) return;
  isConnecting = true;
  console.log('0 players detected. Bot join kar raha hai...');

  bot = mineflayer.createBot({
    host: CONFIG.host,
    port: CONFIG.port,
    username: CONFIG.username,
    version: CONFIG.version || false,
    auth: CONFIG.auth
  });

  bot.once('spawn', () => {
    isConnecting = false;
    console.log(`${CONFIG.username} server mein spawn ho gaya.`);

    clearAntiAfk();
    antiAfkTimer = setInterval(() => {
      if (!bot) return;
      bot.setControlState('jump', true);
      setTimeout(() => bot && bot.setControlState('jump', false), 300);
    }, CONFIG.antiAfkInterval);
  });

  bot.on('playerJoined', (player) => {
    if (!player || player.username === CONFIG.username) return;
    console.log(`Real player join hua (${player.username}). Bot leave kar raha hai...`);
    clearAntiAfk();
    bot.quit('Real player joined');
  });

  bot.on('end', (reason) => {
    clearAntiAfk();
    console.log('Bot disconnected:', reason);
    bot = null;
    isConnecting = false;
  });

  bot.on('error', (err) => {
    clearAntiAfk();
    console.log('Bot error:', err.message);
    bot = null;
    isConnecting = false;
  });
}

async function checkServer() {
  if (bot || isConnecting) {
    if (getRealPlayerCount() > 0 && bot) {
      clearAntiAfk();
      bot.quit('Real player present');
    }
    return;
  }

  try {
    const status = await util.status(CONFIG.host, CONFIG.port, { timeout: 5000 });
    const online = status.players.online;
    console.log(`Online players: ${online}`);

    if (online === 0) {
      startBot();
    }
  } catch (err) {
    console.log('Server check failed:', err.message);
  }
}

checkServer();
setInterval(checkServer, CONFIG.checkInterval);
