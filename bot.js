const mineflayer = require('mineflayer');

const CONFIG = {
  host: process.env.MC_HOST || 'mysticvalley668.mcsh.gg',
  port: Number(process.env.MC_PORT || 25565),
  version: process.env.MC_VERSION || false, // false = auto-detect, ya '1.21.1'
  auth: process.env.MC_AUTH || 'offline',     // 'offline' ya 'microsoft'
  reconnectDelayMs: 4000
};

// Whitelist wale 20 names (Rohan_mc ka casing whitelist.json ke hisaab se rakha hai)
const TEST_NAMES = [
  'solarplay',
  'Rohan_mc',
  'AaravPlays',
  'Karan_YT',
  'VikramCraft',
  'Nikhil_X',
  'devminer',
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
  'KUNAL_XD',
  'Rajveer_MC',
  'AnkitMiner'
];

let index = 0;
let bot = null;
let switching = false;
let switchTimer = null;

function isBotOp(clientBot) {
  const player = clientBot?.players?.[clientBot.username];
  if (!player) return false;
  return Boolean(
    player.isOp ||
    (typeof player.permissionLevel === 'number' && player.permissionLevel >= 2)
  );
}

function triggerSwitch(reason) {
  if (switching || !bot) return;
  switching = true;

  const current = bot;
  const currentName = current.username;
  console.log(`[${currentName}] OP/Creative mil gaya -> disconnect (${reason})`);

  // Agla naam fix karo (sirf 1 baar)
  index = (index + 1) % TEST_NAMES.length;
  console.log(`[NEXT] Agla naam: ${TEST_NAMES[index]}`);

  bot = null;
  try {
    current.removeAllListeners();
    current.quit(reason);
  } catch (_) {}

  clearTimeout(switchTimer);
  switchTimer = setTimeout(startTestBot, CONFIG.reconnectDelayMs);
}

function startTestBot() {
  const username = TEST_NAMES[index];
  switching = false;
  console.log(`\n[${index + 1}/${TEST_NAMES.length}] Connecting as: ${username}`);

  bot = mineflayer.createBot({
    host: CONFIG.host,
    port: CONFIG.port,
    username,
    version: CONFIG.version || false,
    auth: CONFIG.auth
  });

  bot.once('spawn', () => {
    if (!bot) return;
    console.log(`[${username}] Spawned! Gamemode: ${bot.game.gameMode}`);

    if (bot.game.gameMode === 'creative') {
      triggerSwitch('Spawned in creative');
      return;
    }
    if (isBotOp(bot)) {
      triggerSwitch('Spawned as OP');
    }
  });

  // /gamemode creative detect
  bot.on('game', () => {
    if (!bot || switching) return;
    console.log(`[${username}] Gamemode update: ${bot.game.gameMode}`);
    if (bot.game.gameMode === 'creative') {
      triggerSwitch('Gamemode changed to creative');
    }
  });

  // /op detect (player list permission update)
  bot.on('playerUpdated', (player) => {
    if (!bot || switching || !player || player.username !== username) return;
    if (isBotOp(bot)) {
      triggerSwitch('OP granted');
    }
  });

  // Chat/system message fallback (agar OP ya Creative broadcast aaye)
  bot.on('message', (jsonMsg) => {
    if (!bot || switching) return;
    const text = jsonMsg.toString().toLowerCase();
    const u = username.toLowerCase();

    const opMatch =
      text.includes(`made ${u} a server operator`) ||
      text.includes(`opped ${u}`);

    const creativeMatch =
      (text.includes('creative') && (text.includes(u) || text.includes('own game mode')));

    if (opMatch) {
      triggerSwitch('OP detected in chat');
    } else if (creativeMatch) {
      triggerSwitch('Creative detected in chat');
    }
  });

  bot.on('end', (reason) => {
    if (switching) return; // triggerSwitch ne already next join schedule kar diya
    console.log(`[${username}] Disconnected without OP/Creative: ${reason}`);
    bot = null;
    clearTimeout(switchTimer);
    switchTimer = setTimeout(startTestBot, CONFIG.reconnectDelayMs);
  });

  bot.on('error', (err) => {
    console.log(`[${username}] Error: ${err.message}`);
  });
}

startTestBot();
