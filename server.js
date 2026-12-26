const express = require('express');
const crypto = require('crypto');
const path = require('path');

const app = express();
const PORT = process.env.PORT || 3000;

// Admin password is read from the environment (NEVER sent to the browser).
// For initial testing, if you haven't set ADMIN_PASSWORD yet, it defaults to "abc987".
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'abc987';

app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// --- App State (In-memory for starter testing) ---
let state = {
  sessionEpoch: 1,
  playerSectionOn: true,
  registrationOpen: true,
  teamsReady: false,
  settings: {
    teamCount: 3,
    capacityPerTeam: 5,
    teamColors: ['Blue', 'Red', 'Green'],
    goalkeeperNumber: 1,
  },
  players: [], // { id, name, token, isAdmin, teamIndex, number, isGoalkeeper }
};

// Active admin tokens (memory only)
const adminTokens = new Set();

// Connected phones listening for live updates (SSE)
const sseClients = new Set();

// --- Helpers ---
function broadcastUpdate() {
  const payload = `data: ${JSON.stringify({
    type: 'UPDATE',
    epoch: state.sessionEpoch,
  })}\n\n`;
  for (const res of sseClients) {
    res.write(payload);
  }
}

function shuffle(array) {
  const arr = [...array];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = crypto.randomInt(0, i + 1);
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function buildPublicTeams() {
  if (!state.teamsReady) return [];
  const teams = [];
  for (let i = 0; i < state.settings.teamCount; i++) {
    const color = state.settings.teamColors[i] || `Team ${i + 1}`;
    const members = state.players
      .filter((p) => p.teamIndex === i)
      .sort((a, b) => a.number - b.number)
      .map((p) => ({
        name: p.name,
        number: p.number,
        isGoalkeeper: p.isGoalkeeper,
        isAdmin: p.isAdmin,
      }));
    teams.push({ index: i, color, members });
  }
  return teams;
}

function getPublicStatus(playerToken, playerEpoch) {
  const epochMatches = Number(playerEpoch) === state.sessionEpoch;
  const player =
    epochMatches && playerToken
      ? state.players.find((p) => p.token === playerToken)
      : null;

  return {
    sessionEpoch: state.sessionEpoch,
    playerSectionOn: state.playerSectionOn,
    registrationOpen: state.registrationOpen,
    teamsReady: state.teamsReady,
    totalPlayers: state.players.length,
    settings: state.settings,
    you: player
      ? {
          name: player.name,
          isAdmin: player.isAdmin,
          teamColor:
            state.teamsReady && player.teamIndex !== null
              ? state.settings.teamColors[player.teamIndex] ||
                `Team ${player.teamIndex + 1}`
              : null,
          number: state.teamsReady ? player.number : null,
          isGoalkeeper: state.teamsReady ? player.isGoalkeeper : false,
        }
      : null,
    teams: state.teamsReady ? buildPublicTeams() : [],
  };
}

function requireAdmin(req, res, next) {
  const authHeader = req.headers.authorization || '';
  const token = authHeader.replace('Bearer ', '').trim();
  if (!token || !adminTokens.has(token)) {
    return res
      .status(401)
      .json({ error: 'Unauthorized. Please log in as Admin again.' });
  }
  next();
}

// --- Live Updates Endpoint (Server-Sent Events) ---
app.get('/api/events', (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders();

  sseClients.add(res);
  res.write(
    `data: ${JSON.stringify({
      type: 'CONNECTED',
      epoch: state.sessionEpoch,
    })}\n\n`
  );

  const keepAlive = setInterval(() => {
    res.write(': ping\n\n');
  }, 25000);

  req.on('close', () => {
    clearInterval(keepAlive);
    sseClients.delete(res);
  });
});

// --- Public / Player Routes ---
app.get('/api/status', (req, res) => {
  const { token, epoch } = req.query;
  res.json(getPublicStatus(token, epoch));
});

app.post('/api/register', (req, res) => {
  if (!state.playerSectionOn) {
    return res.status(403).json({ error: 'Not time for play.' });
  }
  if (!state.registrationOpen || state.teamsReady) {
    return res.status(403).json({ error: 'Registration is currently closed.' });
  }

  const name = String(req.body.name || '').trim();
  if (!name || name.length > 40) {
    return res
      .status(400)
      .json({ error: 'Please enter a valid name (1–40 characters).' });
  }

  const existingToken = req.body.token;
  const existingEpoch = Number(req.body.epoch);
  if (existingToken && existingEpoch === state.sessionEpoch) {
    const existing = state.players.find((p) => p.token === existingToken);
    if (existing) {
      return res.json({
        token: existing.token,
        epoch: state.sessionEpoch,
        status: getPublicStatus(existing.token, state.sessionEpoch),
      });
    }
  }

  const token = crypto.randomBytes(24).toString('hex');
  const player = {
    id: crypto.randomUUID(),
    name,
    token,
    isAdmin: false,
    teamIndex: null,
    number: null,
    isGoalkeeper: false,
  };

  state.players.push(player);
  broadcastUpdate();

  res.status(201).json({
    token,
    epoch: state.sessionEpoch,
    status: getPublicStatus(token, state.sessionEpoch),
  });
});

// --- Admin Routes ---
app.post('/api/admin/login', (req, res) => {
  const password = String(req.body.password || '');
  if (password !== ADMIN_PASSWORD) {
    return res.status(401).json({ error: 'Incorrect password.' });
  }
  const token = crypto.randomBytes(24).toString('hex');
  adminTokens.add(token);
  res.json({ token });
});

app.get('/api/admin/state', requireAdmin, (req, res) => {
  res.json({
    sessionEpoch: state.sessionEpoch,
    playerSectionOn: state.playerSectionOn,
    registrationOpen: state.registrationOpen,
    teamsReady: state.teamsReady,
    settings: state.settings,
    players: state.players.map((p) => ({
      id: p.id,
      name: p.name,
      isAdmin: p.isAdmin,
      teamColor:
        state.teamsReady && p.teamIndex !== null
          ? state.settings.teamColors[p.teamIndex] || `Team ${p.teamIndex + 1}`
          : null,
      number: p.number,
      isGoalkeeper: p.isGoalkeeper,
    })),
    teams: buildPublicTeams(),
  });
});

app.post('/api/admin/join-as-player', requireAdmin, (req, res) => {
  const name = String(req.body.name || '').trim();
  if (!name || name.length > 40) {
    return res.status(400).json({ error: 'Please enter a valid Admin name.' });
  }
  const existingAdmin = state.players.find((p) => p.isAdmin);
  if (existingAdmin) {
    existingAdmin.name = name;
  } else {
    state.players.push({
      id: crypto.randomUUID(),
      name,
      token: crypto.randomBytes(24).toString('hex'),
      isAdmin: true,
      teamIndex: null,
      number: null,
      isGoalkeeper: false,
    });
  }
  broadcastUpdate();
  res.json({ ok: true });
});

app.post('/api/admin/settings', requireAdmin, (req, res) => {
  if (state.teamsReady) {
    return res
      .status(400)
      .json({ error: 'Cannot change settings after READY. Reset first.' });
  }
  const teamCount = Math.max(
    2,
    Math.min(10, parseInt(req.body.teamCount, 10) || 3)
  );
  const capacityPerTeam = Math.max(
    1,
    Math.min(30, parseInt(req.body.capacityPerTeam, 10) || 5)
  );
  const goalkeeperNumber = Math.max(
    0,
    Math.min(99, parseInt(req.body.goalkeeperNumber, 10) || 1)
  );

  let teamColors = Array.isArray(req.body.teamColors)
    ? req.body.teamColors.map((c) => String(c).trim()).filter(Boolean)
    : [];

  while (teamColors.length < teamCount) {
    teamColors.push(`Team ${teamColors.length + 1}`);
  }
  teamColors = teamColors.slice(0, teamCount);

  state.settings = { teamCount, capacityPerTeam, teamColors, goalkeeperNumber };
  broadcastUpdate();
  res.json({ settings: state.settings });
});

app.post('/api/admin/toggle-player-section', requireAdmin, (req, res) => {
  state.playerSectionOn = Boolean(req.body.on);
  broadcastUpdate();
  res.json({ playerSectionOn: state.playerSectionOn });
});

app.post('/api/admin/toggle-registration', requireAdmin, (req, res) => {
  state.registrationOpen = Boolean(req.body.open);
  broadcastUpdate();
  res.json({ registrationOpen: state.registrationOpen });
});

// Atomic READY: locks registration, shuffles everyone, balances teams (<= 1 diff), assigns numbers & GKs
app.post('/api/admin/ready', requireAdmin, (req, res) => {
  if (state.players.length < state.settings.teamCount) {
    return res.status(400).json({
      error: `Need at least ${state.settings.teamCount} players to divide into ${state.settings.teamCount} teams.`,
    });
  }

  state.registrationOpen = false;
  const shuffled = shuffle(state.players);
  const teams = Array.from({ length: state.settings.teamCount }, () => []);

  // Round-robin distribution guarantees team sizes differ by at most 1
  shuffled.forEach((player, idx) => {
    const teamIndex = idx % state.settings.teamCount;
    player.teamIndex = teamIndex;
    player.isGoalkeeper = false;
    player.number = null;
    teams[teamIndex].push(player);
  });

  // Assign random goalkeeper & sequential jersey numbers per team
  const gkNum = state.settings.goalkeeperNumber;
  teams.forEach((teamMembers) => {
    if (teamMembers.length === 0) return;
    const gkIndex = crypto.randomInt(0, teamMembers.length);
    teamMembers[gkIndex].isGoalkeeper = true;
    teamMembers[gkIndex].number = gkNum;

    let nextNum = 1;
    teamMembers.forEach((member) => {
      if (member.isGoalkeeper) return;
      if (nextNum === gkNum) nextNum++;
      member.number = nextNum++;
    });
  });

  state.teamsReady = true;
  broadcastUpdate();
  res.json({ ok: true, teams: buildPublicTeams() });
});

// Atomic Complete OFF: increments sessionEpoch, turns Player Section OFF, clears registrations
app.post('/api/admin/complete-off', requireAdmin, (req, res) => {
  state.sessionEpoch += 1;
  state.playerSectionOn = false;
  state.registrationOpen = false;
  state.teamsReady = false;
  state.players = [];
  broadcastUpdate();
  res.json({ ok: true, sessionEpoch: state.sessionEpoch });
});

// Fallback to index.html
app.get('*', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

app.listen(PORT, () => {
  console.log(
    `Football Team Division System running at http://localhost:${PORT}`
  );
});
