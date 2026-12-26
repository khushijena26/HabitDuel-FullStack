// Redirect to separate login page if not logged in
let currentUser = JSON.parse(localStorage.getItem("habitduel_user"));
if (!currentUser) {
  window.location.href = "/login.html";
}

let appData = { users: [], challenges: [], feed: [] };
let chartInstance = null;

function showToast(msg) {
  const t = document.getElementById("toast");
  t.textContent = msg;
  t.classList.remove("hidden");
  setTimeout(() => t.classList.add("hidden"), 2500);
}

async function fetchState() {
  const res = await fetch("/api/state");
  appData = await res.json();
  const updated = appData.users.find(u => u.id === currentUser.id);
  if (updated) {
    currentUser = updated;
    localStorage.setItem("habitduel_user", JSON.stringify(currentUser));
  }
  renderAll();
}

document.getElementById("logoutBtn").addEventListener("click", () => {
  localStorage.removeItem("habitduel_user");
  window.location.href = "/login.html";
});

// Tabs
document.querySelectorAll(".nav-btn").forEach(btn => {
  btn.addEventListener("click", () => {
    document.querySelectorAll(".tab-section").forEach(s => s.classList.add("hidden"));
    document.getElementById(`tab-${btn.dataset.tab}`).classList.remove("hidden");
    document.querySelectorAll(".nav-btn").forEach(b => b.classList.toggle("active", b === btn));
    if (btn.dataset.tab === "database") loadDatabaseView();
  });
});

function renderAll() {
  document.getElementById("sidebarUser").textContent = currentUser.name;
  document.getElementById("welcomeName").textContent = currentUser.name.split(" ")[0];
  document.getElementById("statStreak").textContent = currentUser.streak;
  document.getElementById("statPoints").textContent = currentUser.points;
  document.getElementById("statChallenges").textContent = appData.challenges.length;

  document.getElementById("challengesGrid").innerHTML = appData.challenges.map(ch => {
    const pct = Math.min(100, Math.round((ch.progress / ch.duration) * 100));
    return `
      <div class="glass-card p-5 rounded-2xl space-y-3">
        <div class="flex justify-between text-xs">
          <span class="px-2.5 py-1 rounded-full bg-indigo-500/20 text-indigo-300 font-medium">${ch.category}</span>
          <span class="font-mono text-slate-400">Code: ${ch.code}</span>
        </div>
        <h4 class="text-lg font-bold text-white">${ch.title}</h4>
        <p class="text-xs text-slate-400">Day ${ch.progress} of ${ch.duration} (${pct}%)</p>
        <div class="w-full bg-slate-900 h-2.5 rounded-full overflow-hidden">
          <div class="bg-gradient-to-r from-indigo-500 via-purple-500 to-pink-500 h-2.5 rounded-full transition-all" style="width:${pct}%"></div>
        </div>
        <button onclick="checkIn(${ch.id})" class="w-full bg-slate-800/80 hover:bg-gradient-to-r hover:from-indigo-600 hover:to-purple-600 text-white text-sm font-medium py-2.5 rounded-xl transition">Check In Today (+20 pts)</button>
      </div>`;
  }).join("");

  document.getElementById("feedContainer").innerHTML = appData.feed.map(p => `
    <div class="glass-card p-5 rounded-2xl flex items-start gap-4">
      <div class="w-10 h-10 rounded-full ${p.author_color} flex items-center justify-center font-bold shrink-0">${p.author_name.charAt(0)}</div>
      <div class="flex-1">
        <p class="text-sm font-semibold text-white">${p.author_name} <span class="text-slate-400 font-normal">• ${p.challenge_title}</span></p>
        <p class="text-sm text-slate-300 mt-1">${p.note}</p>
        <button onclick="cheer(${p.id})" class="mt-3 text-xs bg-slate-800 hover:bg-indigo-600/40 text-indigo-300 px-3 py-1 rounded-lg transition">👏 Cheer (${p.cheers})</button>
      </div>
    </div>`).join("");

  document.getElementById("leaderboardList").innerHTML = appData.users.map((u, i) => `
    <div class="flex justify-between items-center bg-slate-900/60 p-3.5 rounded-xl border border-slate-800/60">
      <span class="text-sm font-semibold"><span class="${i === 0 ? 'text-amber-400' : 'text-slate-400'} mr-2">#${i + 1}</span>${u.name}</span>
      <span class="text-sm font-bold text-emerald-400">${u.points} pts</span>
    </div>`).join("");

  const ctx = document.getElementById("pointsChart").getContext("2d");
  if (chartInstance) chartInstance.destroy();
  chartInstance = new Chart(ctx, {
    type: "bar",
    data: {
      labels: appData.users.slice(0, 10).map(u => u.name.split(" ")[0]),
      datasets: [{
        data: appData.users.slice(0, 10).map(u => u.points),
        backgroundColor: ["#6366f1","#10b981","#f59e0b","#0ea5e9","#ec4899","#8b5cf6","#14b8a6","#f43f5e","#3b82f6","#a855f7"],
        borderRadius: 10
      }]
    },
    options: {
      plugins: { legend: { display: false } },
      scales: {
        x: { ticks: { color: "#94a3b8" }, grid: { display: false } },
        y: { ticks: { color: "#94a3b8" }, grid: { color: "rgba(148,163,184,0.1)" } }
      }
    }
  });

  lucide.createIcons();
}

// Live SQL Database Table Renderer (Roll column removed)
window.loadDatabaseView = async () => {
  const res = await fetch("/api/database");
  const data = await res.json();

  document.getElementById("sqlUsersTable").innerHTML = `
    <thead><tr><th>ID</th><th>Name</th><th>Streak</th><th>Points</th></tr></thead>
    <tbody>${data.users.map(u => `<tr><td>${u.id}</td><td class="font-semibold text-white">${u.name}</td><td>${u.streak}</td><td class="text-emerald-400 font-bold">${u.points}</td></tr>`).join("")}</tbody>
  `;

  document.getElementById("sqlChallengesTable").innerHTML = `
    <thead><tr><th>ID</th><th>Title</th><th>Category</th><th>Duration</th><th>Progress</th><th>Code</th></tr></thead>
    <tbody>${data.challenges.map(c => `<tr><td>${c.id}</td><td class="font-semibold text-white">${c.title}</td><td>${c.category}</td><td>${c.duration}</td><td>${c.progress}</td><td class="font-mono text-indigo-300">${c.code}</td></tr>`).join("")}</tbody>
  `;

  document.getElementById("sqlFeedTable").innerHTML = `
    <thead><tr><th>ID</th><th>User ID</th><th>Challenge</th><th>Note</th><th>Cheers</th><th>Timestamp</th></tr></thead>
    <tbody>${data.feed.map(f => `<tr><td>${f.id}</td><td>${f.user_id}</td><td class="text-white">${f.challenge_title}</td><td>${f.note}</td><td>${f.cheers}</td><td class="text-xs text-slate-400">${f.created_at}</td></tr>`).join("")}</tbody>
  `;
};

window.checkIn = async (challenge_id) => {
  await fetch("/api/checkin", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ user_id: currentUser.id, challenge_id })
  });
  confetti({ particleCount: 70, spread: 60, origin: { y: 0.7 } });
  showToast("Saved to SQL database! +20 pts");
  fetchState();
};

window.cheer = async (id) => {
  await fetch(`/api/cheer/${id}`, { method: "POST" });
  fetchState();
};

document.getElementById("createChallengeForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const res = await fetch("/api/challenges", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      title: document.getElementById("newTitle").value,
      category: document.getElementById("newCategory").value,
      duration: Number(document.getElementById("newDuration").value),
      user_id: currentUser.id
    })
  });
  const created = await res.json();
  e.target.reset();
  showToast(`Saved! Invite code: ${created.code}`);
  fetchState();
});

fetchState();