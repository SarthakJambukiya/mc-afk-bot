const http = require('http');
const fs = require('fs');
const mineflayer = require('mineflayer');
const util = require('minecraft-server-util');

let PrismarineItem = null;
try {
  PrismarineItem = require('prismarine-item');
} catch (_) {
  PrismarineItem = null;
}

const INITIAL_USERNAMES = [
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

let USERNAMES = [...INITIAL_USERNAMES];

const CONFIG = {
  host: process.env.MC_HOST || 'mysticvalley668.mcsh.gg',
  port: Number(process.env.MC_PORT || 25565),
  version: process.env.MC_VERSION || false,
  auth: process.env.MC_AUTH || 'offline',
  timezone: process.env.TZ_NAME || 'Asia/Kolkata',
  sleepStartHour: 22,
  sleepEndHour: 6,
  checkInterval: 10000,
  countdownSeconds: 300,
  timerAnnounceInterval: 60,
  postCountdownCooldownMs: 15000,
  privilegeSwitchCooldownMs: 8000
};

const DASHBOARD_PASSWORD = process.env.DASHBOARD_PASSWORD || 'survival8496';
const USERNAME_PATTERN = /^[A-Za-z0-9_]{3,16}$/;
const failedLogins = new Map();
let lastAutoSleepAttempt = 0;

let currentNameIndex = 0;
let activeUsername = USERNAMES[currentNameIndex];

let bot = null;
let isConnecting = false;
let isSwitchingPrivilege = false;
let autoJoinPaused = false;
let autoReconnectEnabled = true;
let switchOnPrivilegeEnabled = false;
let nightBedCycleEnabled = true;

let placedBedPos = null;
let isBedCycleRunning = false;

let behaviorTimer = null;
let reconnectTimer = null;
let countdownInterval = null;
let countdownEndTime = null;
let isSleepingRoutine = false;
let countdownEndedAt = 0;
let privilegeCooldownUntil = 0;

let lastServerPingMs = null;
let lastServerPlayers = [];
let lastServerOnlineCount = null;
const startedAt = Date.now();

const recentLogs = [];
const chatHistory = [];

function pushLog(msg) {
  const stamp = new Date().toLocaleTimeString('en-IN', {
    timeZone: CONFIG.timezone,
    hour12: false
  });
  const line = `[${stamp}] ${msg}`;
  recentLogs.push(line);
  if (recentLogs.length > 300) recentLogs.shift();
  console.log(line);
}

function recordChat(sender, text) {
  const stamp = new Date().toLocaleTimeString('en-IN', {
    timeZone: CONFIG.timezone,
    hour12: false
  });
  chatHistory.push(`[${stamp}] ${sender}: ${text}`);
  if (chatHistory.length > 100) chatHistory.shift();
}

const DATA_FILE = process.env.DATA_FILE || './settings.json';
const SAVED_KEYS = ['sleepStartHour', 'sleepEndHour', 'countdownSeconds', 'timerAnnounceInterval'];
let homePos = null;
let isEating = false;

function saveSettings() {
  const config = Object.fromEntries(SAVED_KEYS.map((k) => [k, CONFIG[k]]));
  try {
    fs.writeFileSync(DATA_FILE, JSON.stringify({
      usernames: USERNAMES, activeUsername, config, autoJoinPaused,
      autoReconnectEnabled, switchOnPrivilegeEnabled, nightBedCycleEnabled
    }, null, 2));
  } catch (err) {
    pushLog(`Settings save fail: ${err.message}`);
  }
}

function loadSettings() {
  try {
    if (!fs.existsSync(DATA_FILE)) return;
    const d = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
    if (Array.isArray(d.usernames) && d.usernames.length) USERNAMES = d.usernames;
    currentNameIndex = Math.max(0, USERNAMES.indexOf(d.activeUsername));
    activeUsername = USERNAMES[currentNameIndex];
    for (const k of SAVED_KEYS) if (Number.isFinite(d.config?.[k])) CONFIG[k] = d.config[k];
    autoJoinPaused = d.autoJoinPaused ?? autoJoinPaused;
    autoReconnectEnabled = d.autoReconnectEnabled ?? autoReconnectEnabled;
    switchOnPrivilegeEnabled = d.switchOnPrivilegeEnabled ?? switchOnPrivilegeEnabled;
    nightBedCycleEnabled = d.nightBedCycleEnabled ?? nightBedCycleEnabled;
    pushLog('Saved settings load ho gayi.');
  } catch (err) {
    pushLog(`Settings load fail: ${err.message}`);
  }
}

async function sendAlert(text) {
  const { DISCORD_WEBHOOK_URL: discord, TELEGRAM_BOT_TOKEN: token, TELEGRAM_CHAT_ID: chatId } = process.env;
  const post = async (url, body) => {
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
      });
      if (!res.ok) pushLog(`Alert fail: HTTP ${res.status}`);
    } catch (err) {
      pushLog(`Alert fail: ${err.message}`);
    }
  };
  if (discord) await post(discord, { content: text.slice(0, 1900), allowed_mentions: { parse: [] } });
  if (token && chatId) await post(`https://api.telegram.org/bot${token}/sendMessage`, { chat_id: chatId, text: text.slice(0, 4000) });
}

async function autoEat() {
  if (!bot || isEating || isBedCycleRunning || bot.isSleeping || bot.food >= 14) return;
  const avoid = ['rotten_flesh', 'spider_eye', 'poisonous_potato', 'pufferfish', 'chicken', 'chorus_fruit'];
  const food = bot.inventory.items().find((i) => bot.registry.foodsByName[i.name] && !avoid.includes(i.name));
  if (!food) return;
  isEating = true;
  try {
    await bot.equip(food, 'hand');
    await bot.consume();
    pushLog(`Khana khaya: ${food.name}`);
  } catch (err) {
    pushLog(`Auto-eat fail: ${err.message}`);
  } finally {
    isEating = false;
  }
}

const events = [];
let frozen = false;
let goal = null; // { label, pos: () => position }
let retryCount = 0;
let retryTimer = null;
let stableTimer = null;

function addEvent(text) {
  events.push(`[${new Date().toLocaleTimeString('en-IN', { timeZone: CONFIG.timezone })}] ${text}`);
  if (events.length > 50) events.shift();
}

function stopGoal() {
  goal = null;
  if (bot) bot.clearControlStates();
}

setInterval(() => {
  if (!goal || !bot?.entity || bot.isSleeping || frozen) return;
  const target = goal.pos();
  if (!target) return bot.clearControlStates();
  const near = bot.entity.position.distanceTo(target) <= (goal.label === 'home' ? 1.5 : 3);
  if (near) {
    bot.clearControlStates();
    if (goal.label === 'home') goal = null;
    return;
  }
  bot.lookAt(target.offset(0, 1.6, 0), true);
  bot.setControlState('forward', true);
  bot.setControlState('jump', Boolean(bot.entity.isCollidedHorizontally));
}, 500);

// Network drop par hi retry. Kick hone par retry nahi.
function scheduleRetry() {
  clearTimeout(retryTimer);
  if (autoJoinPaused || retryCount >= 5) return;
  retryCount += 1;
  pushLog(`Reconnect try ${retryCount}/5, ${retryCount * 15}s baad.`);
  retryTimer = setTimeout(() => startBot(false), retryCount * 15000);
}

process.on('SIGTERM', () => {
  stopBot('Server shutdown');
  setTimeout(() => process.exit(0), 500);
});

function getNextUsername() {
  if (!USERNAMES.length) return activeUsername;
  currentNameIndex = (currentNameIndex + 1) % USERNAMES.length;
  activeUsername = USERNAMES[currentNameIndex];
  pushLog(`Next username set to: ${activeUsername}`);
  saveSettings();
  return activeUsername;
}

function getCurrentHourInTimezone() {
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone: CONFIG.timezone,
    hour: '2-digit',
    hourCycle: 'h23'
  });
  return Number(formatter.format(new Date()));
}

function isQuietHours() {
  const hour = getCurrentHourInTimezone();
  const s = CONFIG.sleepStartHour;
  const e = CONFIG.sleepEndHour;
  return s > e ? (hour >= s || hour < e) : (hour >= s && hour < e);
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
  goal = null;
  clearTimeout(stableTimer);
  clearTimeout(retryTimer);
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
    try {
      bot.clearControlStates();
    } catch (_) {}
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
  if (!bot || isSwitchingPrivilege || !switchOnPrivilegeEnabled) return;
  isSwitchingPrivilege = true;

  const current = bot;
  const prevName = current.username;
  pushLog(`[${prevName}] OP/Creative detect hua (${reason}). Agle naam par switch kar raha hai...`);

  getNextUsername();
  privilegeCooldownUntil = Date.now() + CONFIG.privilegeSwitchCooldownMs;
  placedBedPos = null;
  clearTimers();
  bot = null;
  isConnecting = false;

  try {
    current.removeAllListeners();
      current.on('error', () => {});
    current.quit(reason);
  } catch (_) {}
}

function getRealPlayers() {
  if (!bot || !bot.players) return [];
  return Object.keys(bot.players).filter((name) => name !== bot.username);
}

function sendBotChat(message) {
  if (!bot) return false;
  const clean = String(message || '').trim().slice(0, 200);
  if (!clean) return false;
  try {
    bot.chat(clean);
    return true;
  } catch (_) {
    return false;
  }
}

function startPlayerCountdown(playerName = 'Player') {
  if (countdownInterval || !bot) return;

  sendBotChat(`Welcome, ${playerName}! ${formatTime(CONFIG.countdownSeconds)} ka countdown start ho gaya hai.`);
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
      sendBotChat('Countdown complete! Main disconnect ho raha hoon.');
      setTimeout(() => {
        if (bot) {
          clearTimers();
          bot.quit('Player countdown complete');
        }
      }, 400);
      return;
    }

    sendBotChat(`Timer: ${formatTime(remainingSec)} bacha hai.`);
  }, CONFIG.timerAnnounceInterval * 1000);
}

function cancelCountdown() {
  if (countdownInterval) {
    clearInterval(countdownInterval);
    countdownInterval = null;
  }
  countdownEndTime = null;
  pushLog('Countdown cancelled via dashboard.');
}

function schedulePeriodicReconnect() {
  if (reconnectTimer) clearTimeout(reconnectTimer);
  if (!autoReconnectEnabled) return;

  const minutes = randomBetween(50, 60);
  const ms = minutes * 60 * 1000;
  pushLog(`Normal reconnect (with new name) scheduled in ${minutes} minutes.`);

  reconnectTimer = setTimeout(() => {
    if (!bot || !autoReconnectEnabled) return;
    pushLog('Periodic reconnect: naam change karke rejoin kar raha hai...');
    getNextUsername();
    placedBedPos = null;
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

async function ensureBedInHotbar() {
  if (!bot) return null;
  const existing = bot.inventory.items().find((i) => i.name.endsWith('_bed'));
  if (existing) return existing;

  if (
    bot.game?.gameMode === 'creative' &&
    bot.creative?.setInventorySlot &&
    PrismarineItem
  ) {
    const bedItem = bot.registry.itemsByName.red_bed || bot.registry.itemsByName.white_bed;
    if (bedItem) {
      const Item = PrismarineItem(bot.registry);
      await bot.creative.setInventorySlot(36, new Item(bedItem.id, 1));
      return bot.inventory.items().find((i) => i.name.endsWith('_bed')) || null;
    }
  }
  return null;
}

async function placeBedAndSleep(force = false) {
  if (!bot || !bot.entity || isBedCycleRunning || bot.isSleeping) return;
  isBedCycleRunning = true;
  isSleepingRoutine = true;

  bot.clearControlStates();

  try {
    let targetBed = findNearbyBed();

    if (!targetBed && (nightBedCycleEnabled || force)) {
      const bedItem = await ensureBedInHotbar();
      if (bedItem) {
        await bot.equip(bedItem, 'hand');

        const basePos = bot.entity.position.floored().offset(1, -1, 0);
        const groundBlock = bot.blockAt(basePos);
        const spaceBlock = bot.blockAt(basePos.offset(0, 1, 0));

        if (groundBlock && groundBlock.boundingBox === 'block' && spaceBlock?.name === 'air') {
          await bot.placeBlock(groundBlock, { x: 0, y: 1, z: 0 });
          placedBedPos = basePos.offset(0, 1, 0);
          pushLog(`Bed place kiya gaya at ${placedBedPos.x}, ${placedBedPos.y}, ${placedBedPos.z}`);
          targetBed = bot.blockAt(placedBedPos);
        }
      }
    }

    if (targetBed) {
      await bot.lookAt(targetBed.position.offset(0.5, 0.5, 0.5), true);
      await bot.sleep(targetBed);
      pushLog('Bot bed par so gaya.');
    }
  } catch (err) {
    pushLog(`Bed cycle note: ${err.message}`);
  } finally {
    isBedCycleRunning = false;
    isSleepingRoutine = false;
  }
}

async function breakPlacedBed() {
  if (!bot || !placedBedPos) return;
  try {
    const block = bot.blockAt(placedBedPos);
    if (block && block.name.endsWith('_bed') && bot.canDigBlock(block)) {
      await bot.dig(block);
      pushLog('Subah ke baad bed tod diya gaya.');
    }
  } catch (err) {
    pushLog(`Bed break failed: ${err.message}`);
  } finally {
    placedBedPos = null;
  }
}

async function trySleepAtNight() {
  if (!bot || !bot.entity || isSleepingRoutine || bot.isSleeping) return;

  const timeOfDay = bot.time ? bot.time.timeOfDay : 0;
  const isNight = timeOfDay >= 12541 && timeOfDay <= 23459;
  if (!isNight || Date.now() - lastAutoSleepAttempt < 30000) return;
  lastAutoSleepAttempt = Date.now();

  await placeBedAndSleep(false);
}

function randomRoamStep() {
  if (!bot || !bot.entity || bot.isSleeping || isBedCycleRunning || frozen || goal) return;

  const directions = ['forward', 'back', 'left', 'right'];
  const dir = directions[randomBetween(0, directions.length - 1)];
  const moveMs = randomBetween(350, 1100);

  const yaw = Math.random() * Math.PI * 2;
  const pitch = (Math.random() - 0.5) * 0.6;
  // Spawn se 8 block door ho to wapas usi taraf chalo
  const far = homePos && bot.entity.position.distanceTo(homePos) > 8;
  if (far) {
    bot.lookAt(homePos.offset(0, 1.6, 0), true);
  } else {
    bot.look(yaw, pitch, false);
  }

  bot.setControlState(far ? 'forward' : dir, true);
  if (Math.random() < 0.35) {
    bot.setControlState('jump', true);
  }

  setTimeout(() => {
    if (!bot) return;
    bot.clearControlStates();
    if (Math.random() < 0.3) {
      bot.swingArm('right');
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
      pushLog('10:00 PM+ real time: bot leave kar raha hai.');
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

function startBot(force = false) {
  if (bot || isConnecting || !USERNAMES.length) return;
  if (!force && (autoJoinPaused || isQuietHours())) return;
  if (!force && Date.now() - countdownEndedAt < CONFIG.postCountdownCooldownMs) return;
  if (!force && Date.now() < privilegeCooldownUntil) return;

  isConnecting = true;
  isSwitchingPrivilege = false;
  placedBedPos = null;
  pushLog(`Bot join kar raha hai as: ${activeUsername}`);

  bot = mineflayer.createBot({
    host: CONFIG.host,
    port: CONFIG.port,
    username: activeUsername,
    version: CONFIG.version || false,
    auth: CONFIG.auth
  });
  const current = bot;

  current.on('kicked', (reason) => {
    const text = typeof reason === 'string' ? reason : JSON.stringify(reason);
    current.wasKicked = true;
    addEvent(`Kicked: ${text}`);
    pushLog(`Server ne kick kiya: ${text}`);
    sendAlert(`${current.username} kick hua: ${text}`);
  });

  bot.once('spawn', () => {
    isConnecting = false;
    homePos = bot.entity?.position?.clone() || null;
    bot.on('health', autoEat);
    stableTimer = setTimeout(() => { retryCount = 0; }, 60000);
    addEvent(`${current.username} connected`);
    pushLog(`${activeUsername} spawn ho gaya. Gamemode: ${bot.game.gameMode}`);

    if (switchOnPrivilegeEnabled && (bot.game.gameMode === 'creative' || isBotOp(bot))) {
      switchOnPrivilege('Spawned as OP/Creative');
      return;
    }

    const existingPlayers = getRealPlayers();
    if (existingPlayers.length > 0) {
      startPlayerCountdown(existingPlayers[0]);
    }

    bot.on('playerJoined', (player) => {
      if (!player || player.username === bot?.username) return;
      pushLog(`Player join hua: ${player.username}`);
      addEvent(`${player.username} joined`);
      startPlayerCountdown(player.username);
    });

    bot.on('playerLeft', (player) => {
      addEvent(`${player.username} left`);
      if (countdownInterval && getRealPlayers().length === 0) {
        clearInterval(countdownInterval);
        countdownInterval = null;
        countdownEndTime = null;
        pushLog('Sab players chale gaye, countdown cancel.');
      }
    });

    bot.on('game', () => {
      if (!bot || isSwitchingPrivilege || !switchOnPrivilegeEnabled) return;
      if (bot.game.gameMode === 'creative') {
        switchOnPrivilege('Gamemode changed to creative');
      }
    });

    bot.on('playerUpdated', (player) => {
      if (!bot || isSwitchingPrivilege || !switchOnPrivilegeEnabled) return;
      if (!player || player.username !== activeUsername) return;
      if (isBotOp(bot)) {
        switchOnPrivilege('Player became OP');
      }
    });

    bot.on('message', (jsonMsg) => {
      const text = jsonMsg.toString().trim();
      if (text) recordChat('SERVER', text);

      if (!bot || isSwitchingPrivilege || !switchOnPrivilegeEnabled) return;
      const lower = text.toLowerCase();
      const u = activeUsername.toLowerCase();
      if (
        lower.includes(`made ${u} a server operator`) ||
        lower.includes(`opped ${u}`) ||
        (lower.includes('creative') && (lower.includes(u) || lower.includes('own game mode')))
      ) {
        switchOnPrivilege('OP/Creative detected via chat');
      }
    });

    bot.on('time', () => {
      if (bot && !bot.isSleeping) {
        trySleepAtNight();
      }
    });

    bot.on('wake', async () => {
      pushLog('Subah ho gayi, bot bed se uth gaya.');
      await breakPlacedBed();
      scheduleNextAction();
    });

    scheduleNextAction();
    schedulePeriodicReconnect();
  });

  bot.on('end', (reason) => {
    if (bot !== current) return;
    clearTimers();
    placedBedPos = null;
    pushLog(`Bot disconnected: ${reason}`);
    addEvent(`Disconnected: ${reason}`);
    bot = null;
    isConnecting = false;
    if (!current.wasKicked && reason !== 'disconnect.quitting') scheduleRetry();
  });

  bot.on('error', (err) => {
    if (bot !== current) {
      pushLog(`Old connection error: ${err.message}`);
      return;
    }
    clearTimers();
    pushLog(`Bot error: ${err.message}`);
    sendAlert(`Bot error: ${err.message}`);
    addEvent(`Error: ${err.message}`);
    if (!current.wasKicked) setTimeout(scheduleRetry, 0);
    bot = null;
    isConnecting = false;
  });
}

function stopBot(reason = 'Manual disconnect from dashboard') {
  clearTimers();
  placedBedPos = null;
  isConnecting = false;
  if (bot) {
    const current = bot;
    bot = null;
    try {
      current.removeAllListeners();
      current.on('error', () => {});
      current.quit(reason);
    } catch (_) {}
    pushLog(`Bot disconnected: ${reason}`);
  }
}

async function checkServer() {
  try {
    const t0 = Date.now();
    const status = await util.status(CONFIG.host, CONFIG.port, { timeout: 5000 });
    lastServerPingMs = Date.now() - t0;
    lastServerOnlineCount = status.players.online;
    lastServerPlayers = (status.players.sample || []).map((p) => p.name);

    if (isQuietHours()) {
      if (bot) {
        pushLog('Quiet hours start: bot disconnect kar raha hai.');
        stopBot('Quiet hours (10 PM - 6 AM IST)');
      }
      return;
    }

    if (autoJoinPaused || bot || isConnecting) return;
    if (Date.now() - countdownEndedAt < CONFIG.postCountdownCooldownMs) return;
    if (Date.now() < privilegeCooldownUntil) return;

    if (status.players.online === 0) {
      startBot(false);
    }
  } catch (err) {
    lastServerPingMs = null;
    pushLog(`Server check failed: ${err.message}`);
  }
}

function sendJson(res, statusCode, payload) {
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, x-bot-password'
  });
  res.end(JSON.stringify(payload));
}

// 10 galat password ke baad 15 minute ka block
function checkAuth(req, res) {
  const ip = req.headers['cf-connecting-ip'] ||
    String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() ||
    req.socket.remoteAddress;
  const now = Date.now();
  let entry = failedLogins.get(ip);
  if (entry && now > entry.resetAt) {
    failedLogins.delete(ip);
    entry = undefined;
  }
  if (entry && entry.count >= 10) {
    sendJson(res, 429, { error: 'Bahut zyada galat attempts. 15 minute baad try karein.' });
    return false;
  }
  const given = req.headers['x-bot-password'];
  if (given === DASHBOARD_PASSWORD) {
    failedLogins.delete(ip);
    return true;
  }
  if (given) {
    failedLogins.set(ip, { count: (entry?.count || 0) + 1, resetAt: entry?.resetAt || now + 15 * 60 * 1000 });
  }
  sendJson(res, 401, { error: 'Unauthorized' });
  return false;
}

function parseJsonBody(req, callback) {
  let body = '';
  req.on('data', (chunk) => {
    body += chunk.toString();
    if (body.length > 2e5) req.destroy();
  });
  req.on('end', () => {
    try {
      callback(JSON.parse(body || '{}'));
    } catch (_) {
      callback({});
    }
  });
}

const serverPort = process.env.PORT || 3000;
http.createServer((req, res) => {
  const urlPath = (req.url || '/').split('?')[0];

  if (req.method === 'OPTIONS') {
    sendJson(res, 204, {});
    return;
  }

  if (req.method === 'GET' && (urlPath === '/' || urlPath === '/health')) {
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('MC AFK Bot is running');
    return;
  }

  if (urlPath === '/api/status' && req.method === 'GET') {
    if (!checkAuth(req, res)) return;
    sendJson(res, 200, {
      host: CONFIG.host,
      port: CONFIG.port,
      uptimeSec: Math.floor((Date.now() - startedAt) / 1000),
      activeUsername,
      currentNameIndex,
      connected: Boolean(bot),
      isConnecting,
      isSleeping: Boolean(bot?.isSleeping),
      hasPlacedBed: Boolean(placedBedPos),
      nightBedCycleEnabled,
      autoJoinPaused,
      autoReconnectEnabled,
      switchOnPrivilegeEnabled,
      quietHours: isQuietHours(),
      gameMode: bot?.game?.gameMode || null,
      health: bot?.health ?? null,
      frozen,
      goal: goal?.label || null,
      events,
      inventory: (bot?.inventory?.slots || []).filter(Boolean).map((i) => ({ name: i.name, count: i.count })),
      food: bot?.food ?? null,
      position: bot?.entity?.position ? bot.entity.position.floored() : null,
      countdownRemainingSec: countdownEndTime
        ? Math.max(0, Math.ceil((countdownEndTime - Date.now()) / 1000))
        : 0,
      serverPingMs: lastServerPingMs,
      serverOnlineCount: lastServerOnlineCount,
      serverPlayers: lastServerPlayers,
      botPlayers: getRealPlayers(),
      config: {
        sleepStartHour: CONFIG.sleepStartHour,
        sleepEndHour: CONFIG.sleepEndHour,
        countdownSeconds: CONFIG.countdownSeconds,
        timerAnnounceInterval: CONFIG.timerAnnounceInterval
      },
      usernames: USERNAMES,
      logs: recentLogs,
      chatHistory
    });
    return;
  }

  if (urlPath === '/api/config' && req.method === 'POST') {
    if (!checkAuth(req, res)) return;
    parseJsonBody(req, (parsed) => {
      if (typeof parsed.sleepStartHour === 'number') CONFIG.sleepStartHour = Math.max(0, Math.min(23, parsed.sleepStartHour));
      if (typeof parsed.sleepEndHour === 'number') CONFIG.sleepEndHour = Math.max(0, Math.min(23, parsed.sleepEndHour));
      if (typeof parsed.countdownSeconds === 'number') CONFIG.countdownSeconds = Math.max(10, Math.min(3600, parsed.countdownSeconds));
      if (typeof parsed.timerAnnounceInterval === 'number') CONFIG.timerAnnounceInterval = Math.max(5, Math.min(300, parsed.timerAnnounceInterval));
      pushLog('Config updated via dashboard.');
      saveSettings();
      sendJson(res, 200, { ok: true, config: CONFIG });
    });
    return;
  }

  if (urlPath === '/api/action' && req.method === 'POST') {
    if (!checkAuth(req, res)) return;
    parseJsonBody(req, async (parsed) => {
      const action = parsed.action;
      res.on('finish', saveSettings);

      if (action === 'emergency') {
        frozen = !frozen;
        stopGoal();
        pushLog(frozen ? 'Emergency stop: movement band.' : 'Movement resume.');
        sendJson(res, 200, { ok: true });
        return;
      }

      if (['move', 'follow', 'go_home', 'stop_moving'].includes(action)) {
        const fail = (error) => sendJson(res, 400, { error });
        if (!bot?.entity) return fail('Bot connected nahi hai.');
        if (action !== 'stop_moving' && frozen) return fail('Pehle Emergency Stop hatayein.');
        stopGoal();
        if (action === 'move') {
          if (!['forward', 'back', 'left', 'right', 'jump'].includes(parsed.dir)) return fail('Galat direction.');
          bot.setControlState(parsed.dir, true);
          setTimeout(() => bot?.clearControlStates(), 700);
        } else if (action === 'follow') {
          const name = String(parsed.name || '');
          if (!bot.players[name]?.entity) return fail('Player aas-paas nahi dikh raha.');
          goal = { label: name, pos: () => bot?.players[name]?.entity?.position };
        } else if (action === 'go_home') {
          if (!homePos) return fail('Spawn position nahi mili.');
          goal = { label: 'home', pos: () => homePos };
        }
        sendJson(res, 200, { ok: true });
        return;
      }

      if (action === 'rotate') {
        getNextUsername();
        stopBot('Manual rotate');
        setTimeout(() => startBot(true), 1200);
        sendJson(res, 200, { ok: true, activeUsername });
        return;
      }

      if (action === 'select_name' && typeof parsed.index === 'number') {
        currentNameIndex = ((parsed.index % USERNAMES.length) + USERNAMES.length) % USERNAMES.length;
        activeUsername = USERNAMES[currentNameIndex];
        pushLog(`Selected username: ${activeUsername}`);
        stopBot('Manual name select');
        setTimeout(() => startBot(true), 1200);
        sendJson(res, 200, { ok: true, activeUsername });
        return;
      }

      if (action === 'add_name' && parsed.username) {
        const clean = String(parsed.username).trim();
        if (!USERNAME_PATTERN.test(clean)) {
          sendJson(res, 400, { error: 'Username 3-16 characters ka ho: letters, numbers, _' });
          return;
        }
        if (!USERNAMES.includes(clean)) {
          USERNAMES.push(clean);
          pushLog(`Added username: ${clean}`);
        }
        sendJson(res, 200, { ok: true, usernames: USERNAMES });
        return;
      }

      if (action === 'remove_name' && parsed.username) {
        const target = String(parsed.username).trim();
        if (USERNAMES.length > 1 && USERNAMES.includes(target)) {
          const wasActive = target === activeUsername;
          USERNAMES = USERNAMES.filter((u) => u !== target);
          if (wasActive) {
            currentNameIndex = currentNameIndex % USERNAMES.length;
            activeUsername = USERNAMES[currentNameIndex];
            if (bot) {
              stopBot('Active name removed');
              setTimeout(() => startBot(true), 1200);
            }
          } else {
            currentNameIndex = USERNAMES.indexOf(activeUsername);
          }
          pushLog(`Removed username: ${target}`);
        }
        sendJson(res, 200, { ok: true, usernames: USERNAMES });
        return;
      }

      if (action === 'start') {
        autoJoinPaused = false;
        startBot(true);
        sendJson(res, 200, { ok: true, connected: Boolean(bot) });
        return;
      }

      if (action === 'stop') {
        autoJoinPaused = true;
        stopBot('Manual stop');
        sendJson(res, 200, { ok: true, connected: false });
        return;
      }

      if (action === 'toggle_pause') {
        autoJoinPaused = !autoJoinPaused;
        pushLog(`Auto-join ${autoJoinPaused ? 'paused' : 'resumed'}.`);
        sendJson(res, 200, { ok: true, autoJoinPaused });
        return;
      }

      if (action === 'toggle_auto_reconnect') {
        autoReconnectEnabled = !autoReconnectEnabled;
        if (autoReconnectEnabled && bot) schedulePeriodicReconnect();
        if (!autoReconnectEnabled && reconnectTimer) {
          clearTimeout(reconnectTimer);
          reconnectTimer = null;
        }
        pushLog(`Auto-reconnect ${autoReconnectEnabled ? 'enabled' : 'disabled'}.`);
        sendJson(res, 200, { ok: true, autoReconnectEnabled });
        return;
      }

      if (action === 'toggle_privilege_switch') {
        switchOnPrivilegeEnabled = !switchOnPrivilegeEnabled;
        pushLog(`OP/Creative auto-switch ${switchOnPrivilegeEnabled ? 'enabled' : 'disabled'}.`);
        sendJson(res, 200, { ok: true, switchOnPrivilegeEnabled });
        return;
      }

      if (action === 'toggle_bed_cycle') {
        nightBedCycleEnabled = !nightBedCycleEnabled;
        pushLog(`Night bed cycle ${nightBedCycleEnabled ? 'enabled' : 'disabled'}.`);
        sendJson(res, 200, { ok: true, nightBedCycleEnabled });
        return;
      }

      if (action === 'bed_sleep_now') {
        await placeBedAndSleep(true);
        sendJson(res, 200, { ok: true });
        return;
      }

      if (action === 'break_bed_now') {
        await breakPlacedBed();
        sendJson(res, 200, { ok: true });
        return;
      }

      if (action === 'roam_now') {
        randomRoamStep();
        sendJson(res, 200, { ok: true });
        return;
      }

      if (action === 'sleep_now') {
        trySleepAtNight();
        sendJson(res, 200, { ok: true });
        return;
      }

      if (action === 'start_countdown') {
        startPlayerCountdown('Manual');
        sendJson(res, 200, { ok: true });
        return;
      }

      if (action === 'cancel_countdown') {
        cancelCountdown();
        sendJson(res, 200, { ok: true });
        return;
      }

      if (action === 'chat') {
        const ok = sendBotChat(parsed.message);
        sendJson(res, ok ? 200 : 400, { ok });
        return;
      }

      if (action === 'clear_logs') {
        recentLogs.length = 0;
        sendJson(res, 200, { ok: true });
        return;
      }

      sendJson(res, 400, { error: 'Invalid action' });
    });
    return;
  }

  res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end('Not found');
}).listen(serverPort, () => {
  pushLog(`Keep-alive & API server listening on port ${serverPort}`);
});

loadSettings();
checkServer();
setInterval(checkServer, CONFIG.checkInterval);
