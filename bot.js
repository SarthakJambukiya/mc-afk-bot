const http = require('http');
const mineflayer = require('mineflayer');
const util = require('minecraft-server-util');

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
  timerAnnounceInterval: 20,
  postCountdownCooldownMs: 15000,
  privilegeSwitchCooldownMs: 8000
};

const DASHBOARD_PASSWORD = process.env.DASHBOARD_PASSWORD || 'change-this-password';

let currentNameIndex = 0;
let activeUsername = USERNAMES[currentNameIndex];

let bot = null;
let isConnecting = false;
let isSwitchingPrivilege = false;
let autoJoinPaused = false;
let autoReconnectEnabled = true;
let switchOnPrivilegeEnabled = false;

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
let startedAt = Date.now();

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

function getNextUsername() {
  if (!USERNAMES.length) return activeUsername;
  currentNameIndex = (currentNameIndex + 1) % USERNAMES.length;
  activeUsername = USERNAMES[currentNameIndex];
  pushLog(`Next username set to: ${activeUsername}`);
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

function sendBotChat(message) {
  if (!bot) return false;
  const clean = String(message || '').trim().slice(0, 200);
  if (!clean) return false;
  try {
    bot.chat(clean);
    recordChat(activeUsername, clean);
    return true;
  } catch (_) {
    return false;
  }
}

function startPlayerCountdown(playerName = 'Player') {
  if (countdownInterval || !bot) return;

  sendBotChat(`Welcome, ${playerName}! 5 minute ka countdown start ho gaya hai.`);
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
      sendBotChat('5 minute complete! Main disconnect ho raha hoon.');
      setTimeout(() => {
        if (bot) {
          clearTimers();
          bot.quit('5-minute player countdown complete');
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
    pushLog('Raat ho gayi, bot bed par so gaya.');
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
  pushLog(`Bot join kar raha hai as: ${activeUsername}`);

  bot = mineflayer.createBot({
    host: CONFIG.host,
    port: CONFIG.port,
    username: activeUsername,
    version: CONFIG.version || false,
    auth: CONFIG.auth
  });

  bot.once('spawn', () => {
    isConnecting = false;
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
      if (!player || player.username === activeUsername) return;
      pushLog(`Player join hua: ${player.username}`);
      startPlayerCountdown(player.username);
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

    bot.on('wake', () => {
      pushLog('Subah ho gayi, bot bed se uth gaya.');
      scheduleNextAction();
    });

    scheduleNextAction();
    schedulePeriodicReconnect();
  });

  bot.on('end', (reason) => {
    clearTimers();
    pushLog(`Bot disconnected: ${reason}`);
    bot = null;
    isConnecting = false;
  });

  bot.on('error', (err) => {
    clearTimers();
    pushLog(`Bot error: ${err.message}`);
    bot = null;
    isConnecting = false;
  });
}

function stopBot(reason = 'Manual disconnect from dashboard') {
  clearTimers();
  isConnecting = false;
  if (bot) {
    const current = bot;
    bot = null;
    try {
      current.removeAllListeners();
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

function isAuthorized(req) {
  return req.headers['x-bot-password'] === DASHBOARD_PASSWORD;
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

  // UptimeRobot ke liye open keep-alive endpoint
  if (req.method === 'GET' && (urlPath === '/' || urlPath === '/health')) {
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('MC AFK Bot is running');
    return;
  }

  if (urlPath === '/api/status' && req.method === 'GET') {
    if (!isAuthorized(req)) {
      sendJson(res, 401, { error: 'Unauthorized' });
      return;
    }
    sendJson(res, 200, {
      host: CONFIG.host,
      port: CONFIG.port,
      uptimeSec: Math.floor((Date.now() - startedAt) / 1000),
      activeUsername,
      currentNameIndex,
      connected: Boolean(bot),
      isConnecting,
      isSleeping: Boolean(bot?.isSleeping),
      autoJoinPaused,
      autoReconnectEnabled,
      switchOnPrivilegeEnabled,
      quietHours: isQuietHours(),
      gameMode: bot?.game?.gameMode || null,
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
    if (!isAuthorized(req)) {
      sendJson(res, 401, { error: 'Unauthorized' });
      return;
    }
    parseJsonBody(req, (parsed) => {
      if (typeof parsed.sleepStartHour === 'number') CONFIG.sleepStartHour = Math.max(0, Math.min(23, parsed.sleepStartHour));
      if (typeof parsed.sleepEndHour === 'number') CONFIG.sleepEndHour = Math.max(0, Math.min(23, parsed.sleepEndHour));
      if (typeof parsed.countdownSeconds === 'number') CONFIG.countdownSeconds = Math.max(10, Math.min(3600, parsed.countdownSeconds));
      if (typeof parsed.timerAnnounceInterval === 'number') CONFIG.timerAnnounceInterval = Math.max(5, Math.min(300, parsed.timerAnnounceInterval));
      pushLog('Config updated via dashboard.');
      sendJson(res, 200, { ok: true, config: CONFIG });
    });
    return;
  }

  if (urlPath === '/api/action' && req.method === 'POST') {
    if (!isAuthorized(req)) {
      sendJson(res, 401, { error: 'Unauthorized' });
      return;
    }
    parseJsonBody(req, (parsed) => {
      const action = parsed.action;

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
        if (clean && !USERNAMES.includes(clean)) {
          USERNAMES.push(clean);
          pushLog(`Added username: ${clean}`);
        }
        sendJson(res, 200, { ok: true, usernames: USERNAMES });
        return;
      }

      if (action === 'remove_name' && parsed.username) {
        const target = String(parsed.username).trim();
        if (USERNAMES.length > 1) {
          USERNAMES = USERNAMES.filter((u) => u !== target);
          currentNameIndex = currentNameIndex % USERNAMES.length;
          activeUsername = USERNAMES[currentNameIndex];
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

checkServer();
setInterval(checkServer, CONFIG.checkInterval);
