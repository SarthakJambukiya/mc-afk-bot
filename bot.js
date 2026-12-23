const http = require('http');
const mineflayer = require('mineflayer');
const util = require('minecraft-server-util');

// 20 whitelisted names (whitelist.json casing ke hisaab se sync)
const USERNAMES = [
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

const CONFIG = {
  host: process.env.MC_HOST || 'mysticvalley668.mcsh.gg',
  port: Number(process.env.MC_PORT || 25565),
  version: process.env.MC_VERSION || false, // false = auto-detect, ya '1.21.1'
  auth: process.env.MC_AUTH || 'offline',     // 'offline' ya 'microsoft'
  timezone: process.env.TZ_NAME || 'Asia/Kolkata',
  sleepStartHour: 22, // 10:00 PM real time
  sleepEndHour: 6,    // 6:00 AM real time
  checkInterval: 10000,
  countdownSeconds: 300,      // 5 minutes
  timerAnnounceInterval: 20,  // har 20 seconds mein chat timer
  postCountdownCooldownMs: 15000,
  privilegeSwitchCooldownMs: 8000
};

let currentNameIndex = 0;
let activeUsername = USERNAMES[currentNameIndex];

let bot = null;
let isConnecting = false;
let isSwitchingPrivilege = false;
let behaviorTimer = null;
let reconnectTimer = null;
let countdownInterval = null;
let countdownEndTime = null;
let isSleepingRoutine = false;
let countdownEndedAt = 0;
let privilegeCooldownUntil = 0;

// Render ke liye HTTP keep-alive server
const port = process.env.PORT || 3000;
http.createServer((req, res) => {
  res.writeHead(200, { 'Content-Type': 'text/plain' });
  res.end('MC AFK Bot is running');
}).listen(port, () => {
  console.log(`Keep-alive server listening on port ${port}`);
});

function getNextUsername() {
  currentNameIndex = (currentNameIndex + 1) % USERNAMES.length;
  activeUsername = USERNAMES[currentNameIndex];
  console.log(`Next username set to: ${activeUsername}`);
  return activeUsername;
}

function getCurrentHourInTimezone() {
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone: CONFIG.timezone,
    hour: '2-digit',
    hour12: false
  });
  return Number(formatter.format(new Date()));
}

function isQuietHours() {
  const hour = getCurrentHourInTimezone();
  return hour >= CONFIG.sleepStartHour || hour < CONFIG.sleepEndHour;
}

function randomBetween(min, max) {
  return Math.floor(Math.random() * (max - min + 1)) + min;
}

function formatTime(totalSec) {
  const s = Math.max(0, totalSec);
  const mins = Math.floor(s / 60);
  const secs = s % 60;
  return `${mins}m ${String(secs).padStart(2, '0')}s`;
}

function clearTimers() {
  if (behaviorTimer) {
    clearTimeout(behaviorTimer);
    behaviorTimer = null;
  }
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  if (countdownInterval) {
    clearInterval(countdownInterval);
    countdownInterval = null;
  }
  countdownEndTime = null;
  if (bot) {
    bot.clearControlStates();
  }
}

function isBotOp(clientBot) {
  const player = clientBot?.players?.[clientBot.username];
  if (!player) return false;
  return Boolean(
    player.isOp ||
    (typeof player.permissionLevel === 'number' && player.permissionLevel >= 2)
  );
}

function switchOnPrivilege(reason) {
  if (!bot || isSwitchingPrivilege) return;
  isSwitchingPrivilege = true;

  const current = bot;
  const prevName = current.username;
  console.log(`[${prevName}] OP/Creative detect hua (${reason}). Agle naam par switch kar raha hai...`);

  getNextUsername();
  privilegeCooldownUntil = Date.now() + CONFIG.privilegeSwitchCooldownMs;
  clearTimers();
  bot = null;
  isConnecting = false;

  try {
    current.removeAllListeners();
    current.quit(reason);
  } catch (_) {}
}

function getRealPlayers() {
  if (!bot || !bot.players) return [];
  return Object.keys(bot.players).filter((name) => name !== activeUsername);
}

function startPlayerCountdown(playerName) {
  if (countdownInterval) return;

  try {
    bot.chat(`Welcome, ${playerName}! 5 minute ka countdown start ho gaya hai.`);
  } catch (_) {}

  countdownEndTime = Date.now() + CONFIG.countdownSeconds * 1000;

  countdownInterval = setInterval(() => {
    if (!bot) {
      clearInterval(countdownInterval);
      countdownInterval = null;
      return;
    }

    const remainingSec = Math.ceil((countdownEndTime - Date.now()) / 1000);

    if (remainingSec <= 0) {
      clearInterval(countdownInterval);
      countdownInterval = null;
      countdownEndedAt = Date.now();
      try {
        bot.chat('5 minute complete! Main disconnect ho raha hoon.');
      } catch (_) {}
      setTimeout(() => {
        if (bot) {
          clearTimers();
          bot.quit('5-minute player countdown complete');
        }
      }, 400);
      return;
    }

    try {
      bot.chat(`Timer: ${formatTime(remainingSec)} bacha hai.`);
    } catch (_) {}
  }, CONFIG.timerAnnounceInterval * 1000);
}

function schedulePeriodicReconnect() {
  if (reconnectTimer) clearTimeout(reconnectTimer);
  const minutes = randomBetween(50, 60);
  const ms = minutes * 60 * 1000;
  console.log(`Normal reconnect (with new name) scheduled in ${minutes} minutes.`);

  reconnectTimer = setTimeout(() => {
    if (!bot) return;
    console.log('Periodic reconnect: naam change karke rejoin kar raha hai...');
    getNextUsername();
    clearTimers();
    bot.quit('Periodic 50-60 min reconnect');
  }, ms);
}

function findNearbyBed() {
  if (!bot || !bot.entity) return null;
  const bedIds = Object.values(bot.registry.blocksByName)
    .filter((b) => b.name.endsWith('_bed'))
    .map((b) => b.id);

  return bot.findBlock({
    matching: bedIds,
    maxDistance: 12
  });
}

async function trySleepAtNight() {
  if (!bot || !bot.entity || isSleepingRoutine || bot.isSleeping) return;

  const timeOfDay = bot.time ? bot.time.timeOfDay : 0;
  const isNight = timeOfDay >= 12541 && timeOfDay <= 23459;
  if (!isNight) return;

  const bed = findNearbyBed();
  if (!bed) return;

  isSleepingRoutine = true;
  if (behaviorTimer) {
    clearTimeout(behaviorTimer);
    behaviorTimer = null;
  }
  bot.clearControlStates();

  try {
    const center = bed.position.offset(0.5, 0.5, 0.5);
    await bot.lookAt(center, true);

    const dist = bot.entity.position.distanceTo(center);
    if (dist > 2.5) {
      bot.setControlState('forward', true);
      await new Promise((r) => setTimeout(r, 700));
      bot.clearControlStates();
    }

    await bot.sleep(bed);
    console.log('Raat ho gayi, bot bed par so gaya.');
  } catch (_) {
    // Bed occupied/unreachable ho to ignore
  } finally {
    isSleepingRoutine = false;
  }
}

function randomRoamStep() {
  if (!bot || !bot.entity || bot.isSleeping) return;

  const directions = ['forward', 'back', 'left', 'right'];
  const dir = directions[randomBetween(0, directions.length - 1)];
  const moveMs = randomBetween(350, 1100);

  const yaw = Math.random() * Math.PI * 2;
  const pitch = (Math.random() - 0.5) * 0.6;
  bot.look(yaw, pitch, false);

  bot.setControlState(dir, true);
  if (Math.random() < 0.35) {
    bot.setControlState('jump', true);
  }

  setTimeout(() => {
    if (!bot) return;
    bot.clearControlStates();
    if (Math.random() < 0.3) {
      bot.swingArm('right'); // sirf air swing, block break nahi
    }
  }, moveMs);
}

function scheduleNextAction() {
  if (behaviorTimer) clearTimeout(behaviorTimer);
  if (!bot) return;

  const delay = randomBetween(6000, 18000);
  behaviorTimer = setTimeout(async () => {
    if (!bot) return;

    if (isQuietHours()) {
      console.log('10:00 PM+ real time: bot leave kar raha hai.');
      clearTimers();
      bot.quit('Quiet hours (10 PM - 6 AM IST)');
      return;
    }

    await trySleepAtNight();

    if (!bot.isSleeping) {
      randomRoamStep();
    }

    scheduleNextAction();
  }, delay);
}

function startBot() {
  if (bot || isConnecting || isQuietHours()) return;
  if (Date.now() - countdownEndedAt < CONFIG.postCountdownCooldownMs) return;
  if (Date.now() < privilegeCooldownUntil) return;

  isConnecting = true;
  isSwitchingPrivilege = false;
  console.log(`Bot join kar raha hai as: ${activeUsername}`);

  bot = mineflayer.createBot({
    host: CONFIG.host,
    port: CONFIG.port,
    username: activeUsername,
    version: CONFIG.version || false,
    auth: CONFIG.auth
  });

  bot.once('spawn', () => {
    isConnecting = false;
    console.log(`${activeUsername} spawn ho gaya. Gamemode: ${bot.game.gameMode}`);

    if (bot.game.gameMode === 'creative') {
      switchOnPrivilege('Spawned in creative');
      return;
    }
    if (isBotOp(bot)) {
      switchOnPrivilege('Spawned as OP');
      return;
    }

    const existingPlayers = getRealPlayers();
    if (existingPlayers.length > 0) {
      startPlayerCountdown(existingPlayers[0]);
    }

    bot.on('playerJoined', (player) => {
      if (!player || player.username === activeUsername) return;
      console.log(`Player join hua: ${player.username}`);
      startPlayerCountdown(player.username);
    });

    bot.on('game', () => {
      if (!bot || isSwitchingPrivilege) return;
      if (bot.game.gameMode === 'creative') {
        switchOnPrivilege('Gamemode changed to creative');
      }
    });

    bot.on('playerUpdated', (player) => {
      if (!bot || isSwitchingPrivilege || !player || player.username !== activeUsername) return;
      if (isBotOp(bot)) {
        switchOnPrivilege('Player became OP');
      }
    });

    bot.on('message', (jsonMsg) => {
      if (!bot || isSwitchingPrivilege) return;
      const text = jsonMsg.toString().toLowerCase();
      const u = activeUsername.toLowerCase();
      if (
        text.includes(`made ${u} a server operator`) ||
        text.includes(`opped ${u}`) ||
        (text.includes('creative') && (text.includes(u) || text.includes('own game mode')))
      ) {
        switchOnPrivilege('OP/Creative detected via chat');
      }
    });

    bot.on('time', () => {
      if (bot && !bot.isSleeping) {
        trySleepAtNight();
      }
    });

    bot.on('wake', () => {
      console.log('Subah ho gayi, bot bed se uth gaya.');
      scheduleNextAction();
    });

    scheduleNextAction();
    schedulePeriodicReconnect();
  });

  bot.on('end', (reason) => {
    clearTimers();
    console.log('Bot disconnected:', reason);
    bot = null;
    isConnecting = false;
  });

  bot.on('error', (err) => {
    clearTimers();
    console.log('Bot error:', err.message);
    bot = null;
    isConnecting = false;
  });
}

async function checkServer() {
  if (isQuietHours()) {
    if (bot) {
      console.log('Quiet hours start: bot disconnect kar raha hai.');
      clearTimers();
      bot.quit('Quiet hours');
    }
    return;
  }

  if (bot || isConnecting) return;
  if (Date.now() - countdownEndedAt < CONFIG.postCountdownCooldownMs) return;
  if (Date.now() < privilegeCooldownUntil) return;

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
