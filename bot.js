const mineflayer = require('mineflayer');

const CONFIG = {
  host: process.env.MC_HOST || 'YOUR_SERVER_IP',
  port: Number(process.env.MC_PORT || 25565),
  version: process.env.MC_VERSION || false, // false = auto-detect, ya '1.21.1'
  auth: process.env.MC_AUTH || 'offline',     // 'offline' ya 'microsoft'
  reconnectDelayMs: 5000
};

// Pehle wale sabhi 20 names
const TEST_NAMES = [
  'solarplay',
  'Rohan_MC',
  'AaravPlays',
  'Karan_YT',
  'VikramCraft',
  'Nikhil_X',
  'DevMiner',
  'Siddharth07',
  'ArjunBlock',
  'Priya_Builds',
  'KabirPlays',
  'Meet_Gamer',
  'Parth_MC',
  'HarshCraft',
  'Tushar_99',
  'Yash_Live',
  'OmkarPlays',
  'Kunal_XD',
  'Rajveer_MC',
  'AnkitMiner'
];

let index = 0;
let bot = null;
let switching = false;

function isBotOp(clientBot) {
  const player = clientBot.players?.[clientBot.username];
  if (!player) return false;
  return Boolean(
    player.isOp ||
    (typeof player.permissionLevel === 'number' && player.permissionLevel >= 2)
  );
}

function triggerSwitch(reason) {
  if (switching || !bot) return;
  switching = true;
  console.log(`[${bot.username}] Switch triggered: ${reason}`);

  index = (index + 1) % TEST_NAMES.length;
  const current = bot;
  bot = null;

  try {
    current.quit(reason);
  } catch (_) {}
}

function startTestBot() {
  const username = TEST_NAMES[index];
  switching = false;
  console.log(`\nConnecting as: ${username}`);

  bot = mineflayer.createBot({
    host: CONFIG.host,
    port: CONFIG.port,
    username,
    version: CONFIG.version || false,
    auth: CONFIG.auth
  });

  bot.once('spawn', () => {
    console.log(`[${username}] Spawned! GameMode: ${bot.game.gameMode}`);

    if (bot.game.gameMode === 'creative') {
      triggerSwitch('Already in creative mode');
      return;
    }
    if (isBotOp(bot)) {
      triggerSwitch('Already OP');
    }
  });

  // Gamemode change detect (e.g. /gamemode creative)
  bot.on('game', () => {
    if (!bot) return;
    console.log(`[${bot.username}] GameMode update: ${bot.game.gameMode}`);
    if (bot.game.gameMode === 'creative') {
      triggerSwitch('Gamemode changed to creative');
    }
  });

  // OP / permission change detect (e.g. /op)
  bot.on('playerUpdated', (player) => {
    if (!bot || !player || player.username !== username) return;
    if (isBotOp(bot)) {
      triggerSwitch('Player became OP');
    }
  });

  // Chat/system message fallback
  bot.on('message', (jsonMsg) => {
    if (!bot) return;
    const text = jsonMsg.toString().toLowerCase();
    const u = username.toLowerCase();
    if (
      (text.includes(`made ${u} a server operator`) || text.includes(`opped ${u}`)) ||
      (text.includes(`set own game mode to creative`) && text.includes(u)) ||
      (text.includes(`game mode of ${u}`) && text.includes('creative'))
    ) {
      triggerSwitch('OP/Creative detected via chat');
    }
  });

  bot.on('end', (reason) => {
    console.log(`[${username}] Disconnected: ${reason}`);
    bot = null;
    setTimeout(startTestBot, CONFIG.reconnectDelayMs);
  });

  bot.on('error', (err) => {
    console.log(`[${username}] Error: ${err.message}`);
  });
}

startTestBot();
