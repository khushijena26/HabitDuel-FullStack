// Safely parse stored user and redirect to login page if missing/invalid
let currentUser = null;
try {
  const raw = localStorage.getItem("habitduel_user");
  currentUser = raw ? JSON.parse(raw) : null;
} catch (err) {
  localStorage.removeItem("habitduel_user");
  currentUser = null;
}

if (!currentUser || !currentUser.id) {
  window.location.href = "/login.html";
} else {
  let appData = { users: [], challenges: [], feed: [], challenge_members: [], todayCheckins: [] };
  let friendsData = { friends: [], incoming: [], outgoing: [] };
  let activeFriendId = null;
  let activeMessages = [];
  let chatPollTimer = null;
  let currentTab = "dashboard";
  let chartInstance = null;
  let selectedDuration = 7;
  let isCustomDuration = false;
  let latestInviteCode = "";
  let feedFilter = "all";
  let leaderboardScope = "global";

  function escapeHtml(value) {
    return String(value ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function showToast(msg) {
    const t = document.getElementById("toast");
    t.textContent = msg;
    t.classList.remove("hidden");
    setTimeout(() => t.classList.add("hidden"), 2500);
  }

  async function fetchState() {
    try {
      const res = await fetch(`/api/state?user_id=${currentUser.id}`);
      if (!res.ok) throw new Error("Failed to fetch state");
      const data = await res.json();
      appData = {
        users: data.users || [],
        challenges: data.challenges || [],
        feed: data.feed || [],
        challenge_members: data.challenge_members || [],
        todayCheckins: data.todayCheckins || []
      };
      const updated = appData.users.find((u) => u.id === currentUser.id);
      if (updated) {
        currentUser = updated;
        localStorage.setItem("habitduel_user", JSON.stringify(currentUser));
      }
      renderAll();
    } catch (err) {
      showToast("Could not reach server. Check MySQL connection.");
      renderAll();
    }
  }

  document.getElementById("logoutBtn").addEventListener("click", () => {
    localStorage.removeItem("habitduel_user");
    window.location.href = "/login.html";
  });

  function startChatPolling() {
    stopChatPolling();
    chatPollTimer = setInterval(async () => {
      if (currentTab !== "friends") {
        stopChatPolling();
        return;
      }
      await fetchFriends({ silent: true });
      if (activeFriendId) {
        await fetchMessages(activeFriendId, { scrollIfNearBottom: true });
      }
    }, 3000);
  }

  function stopChatPolling() {
    if (chatPollTimer) {
      clearInterval(chatPollTimer);
      chatPollTimer = null;
    }
  }

  // Reusable tab switcher
  window.switchTab = (tabName) => {
    currentTab = tabName;
    document.querySelectorAll(".tab-section").forEach((s) => {
      s.classList.add("hidden");
      s.classList.remove("lg:flex");
    });
    const targetSection = document.getElementById(`tab-${tabName}`);
    if (targetSection) {
      targetSection.classList.remove("hidden");
      if (tabName === "feed") targetSection.classList.add("lg:flex");
    }
    document.querySelectorAll(".nav-btn").forEach((b) => b.classList.toggle("active", b.dataset.tab === tabName));

    if (tabName === "leaderboard") fetchState();
    if (tabName === "feed") {
      fetchFriends({ silent: true });
      fetchState();
    }
    if (tabName === "friends") {
      fetchFriends();
      if (activeFriendId) fetchMessages(activeFriendId, { scrollToBottom: true });
      startChatPolling();
    } else {
      stopChatPolling();
      closeInvitePopover();
    }
  };

  // --- FRIENDS & CHAT ---
  function formatChatTime(timestamp) {
    if (!timestamp) return "";
    const d = new Date(timestamp);
    if (Number.isNaN(d.getTime())) return "";
    return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  }

  function updateFriendsBadge() {
    const incomingCount = (friendsData.incoming || []).length;
    const unreadTotal = (friendsData.friends || []).reduce(
      (sum, f) => sum + Number(f.unread_count || 0),
      0
    );
    const total = incomingCount + unreadTotal;
    const badge = document.getElementById("friendsNavBadge");
    if (!badge) return;
    if (total > 0) {
      badge.textContent = total > 99 ? "99+" : String(total);
      badge.classList.remove("hidden");
    } else {
      badge.classList.add("hidden");
    }
  }

  async function fetchFriends(options = {}) {
    try {
      const res = await fetch(`/api/friends/${currentUser.id}`);
      if (!res.ok) throw new Error("Failed to load friends");
      const data = await res.json();
      friendsData = {
        friends: data.friends || [],
        incoming: data.incoming || [],
        outgoing: data.outgoing || []
      };

      // If active friend was removed, reset chat panel
      if (activeFriendId && !friendsData.friends.some((f) => Number(f.id) === Number(activeFriendId))) {
        activeFriendId = null;
        activeMessages = [];
        document.getElementById("chatActiveView").classList.add("hidden");
        document.getElementById("chatEmptyState").classList.remove("hidden");
        closeInvitePopover();
      }

      updateFriendsBadge();
      renderFriendsPanel();
      renderFeedSection();
      renderLeaderboardSection();
    } catch (err) {
      if (!options.silent) showToast("Could not load friends.");
    }
  }

  function renderFriendsPanel() {
    const pendingList = document.getElementById("pendingRequestsList");
    const pendingCount = document.getElementById("pendingRequestsCount");
    const friendsList = document.getElementById("friendsList");
    const friendsCount = document.getElementById("friendsListCount");

    const incoming = friendsData.incoming || [];
    const outgoing = friendsData.outgoing || [];
    const friends = friendsData.friends || [];

    pendingCount.textContent = incoming.length + outgoing.length;
    friendsCount.textContent = friends.length;

    if (incoming.length === 0 && outgoing.length === 0) {
      pendingList.innerHTML = `<p class="text-xs text-slate-500 text-center py-2">No pending requests.</p>`;
    } else {
      const incomingHtml = incoming
        .map(
          (req) => `
          <div class="bg-slate-900/70 border border-slate-800/80 rounded-xl p-3 flex items-center justify-between gap-2.5">
            <div class="flex items-center gap-2.5 min-w-0">
              <div class="w-9 h-9 rounded-full ${escapeHtml(req.color || "bg-indigo-500")} flex items-center justify-center font-bold text-xs text-white shrink-0">${escapeHtml((req.name || "?").charAt(0).toUpperCase())}</div>
              <div class="min-w-0">
                <p class="text-xs font-semibold text-white truncate">${escapeHtml(req.name)}</p>
                <p class="text-[11px] text-slate-400 truncate">${escapeHtml(req.email)}</p>
              </div>
            </div>
            <div class="flex items-center gap-1.5 shrink-0">
              <button type="button" onclick="respondFriendRequest(${req.friendship_id}, 'accept')" class="bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] font-semibold px-2.5 py-1.5 rounded-lg transition">Accept</button>
              <button type="button" onclick="respondFriendRequest(${req.friendship_id}, 'decline')" class="bg-slate-800 hover:bg-rose-600/30 text-slate-300 hover:text-rose-300 text-[11px] font-semibold px-2.5 py-1.5 rounded-lg transition">Decline</button>
            </div>
          </div>`
        )
        .join("");

      const outgoingHtml = outgoing
        .map(
          (req) => `
          <div class="bg-slate-900/40 border border-slate-800/60 rounded-xl p-3 flex items-center justify-between gap-2.5">
            <div class="flex items-center gap-2.5 min-w-0">
              <div class="w-8 h-8 rounded-full ${escapeHtml(req.color || "bg-slate-600")} flex items-center justify-center font-bold text-xs text-white shrink-0">${escapeHtml((req.name || "?").charAt(0).toUpperCase())}</div>
              <div class="min-w-0">
                <p class="text-xs font-semibold text-slate-200 truncate">${escapeHtml(req.name)}</p>
                <p class="text-[11px] text-slate-500 truncate">${escapeHtml(req.email)}</p>
              </div>
            </div>
            <span class="text-[10px] font-semibold uppercase tracking-wider px-2 py-0.5 rounded-full bg-amber-500/15 text-amber-300 border border-amber-500/25 shrink-0">Pending</span>
          </div>`
        )
        .join("");

      pendingList.innerHTML = incomingHtml + outgoingHtml;
    }

    if (friends.length === 0) {
      friendsList.innerHTML = `<p class="text-xs text-slate-500 text-center py-4">No friends yet. Add someone by email above!</p>`;
    } else {
      friendsList.innerHTML = friends
        .map((f) => {
          const isSelected = Number(f.id) === Number(activeFriendId);
          const unread = Number(f.unread_count || 0);
          return `
            <button type="button" onclick="selectFriend(${f.id})" class="w-full text-left rounded-xl p-3 flex items-center justify-between gap-3 border transition ${
              isSelected
                ? "bg-indigo-500/15 border-indigo-500/45 shadow-md shadow-indigo-500/10"
                : "bg-slate-900/60 border-slate-800/70 hover:border-slate-700 hover:bg-slate-800/60"
            }">
              <div class="flex items-center gap-3 min-w-0">
                <div class="w-10 h-10 rounded-full ${escapeHtml(f.color || "bg-indigo-500")} flex items-center justify-center font-bold text-sm text-white shrink-0">${escapeHtml((f.name || "?").charAt(0).toUpperCase())}</div>
                <div class="min-w-0">
                  <p class="text-sm font-semibold text-white truncate">${escapeHtml(f.name)}</p>
                  <p class="text-[11px] text-slate-400 truncate">${f.streak || 0}d streak • <span class="text-emerald-400 font-medium">${f.points || 0} pts</span></p>
                </div>
              </div>
              ${
                unread > 0
                  ? `<span class="min-w-[20px] h-5 px-1.5 rounded-full bg-rose-500 text-white text-[11px] font-bold flex items-center justify-center shrink-0">${unread > 99 ? "99+" : unread}</span>`
                  : ""
              }
            </button>`;
        })
        .join("");
    }

    lucide.createIcons();
  }

  window.respondFriendRequest = async (friendshipId, action) => {
    try {
      const res = await fetch("/api/friends/respond", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          friendship_id: friendshipId,
          user_id: currentUser.id,
          action
        })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        showToast(data.error || "Could not update request.");
        return;
      }
      showToast(action === "accept" ? "Friend request accepted!" : "Friend request declined.");
      await fetchFriends();
    } catch (err) {
      showToast("Network error while responding.");
    }
  };

  window.selectFriend = async (friendId) => {
    const friend = (friendsData.friends || []).find((f) => Number(f.id) === Number(friendId));
    if (!friend) return;

    activeFriendId = Number(friend.id);
    closeInvitePopover();

    const avatar = document.getElementById("chatFriendAvatar");
    avatar.className = `w-10 h-10 rounded-full ${friend.color || "bg-indigo-500"} flex items-center justify-center font-bold text-white shrink-0`;
    avatar.textContent = (friend.name || "?").charAt(0).toUpperCase();
    document.getElementById("chatFriendName").textContent = friend.name;
    document.getElementById("chatFriendMeta").textContent = `${friend.email} • ${friend.streak || 0}d streak • ${friend.points || 0} pts`;

    document.getElementById("chatEmptyState").classList.add("hidden");
    document.getElementById("chatActiveView").classList.remove("hidden");

    // Optimistically clear unread badge for selected friend
    friend.unread_count = 0;
    updateFriendsBadge();
    renderFriendsPanel();

    await fetchMessages(activeFriendId, { scrollToBottom: true });
    document.getElementById("chatMessageInput").focus();
  };

  async function fetchMessages(friendId, options = {}) {
    try {
      const container = document.getElementById("chatMessages");
      const nearBottom =
        container.scrollHeight - container.scrollTop - container.clientHeight < 80;

      const res = await fetch(`/api/messages/${currentUser.id}/${friendId}`);
      if (!res.ok) return;
      const data = await res.json();
      activeMessages = data.messages || [];

      renderMessages();
      if (options.scrollToBottom || (options.scrollIfNearBottom && nearBottom)) {
        container.scrollTop = container.scrollHeight;
      }
    } catch (err) {
      // ignore transient polling error
    }
  }

  function renderMessageContentHtml(rawContent) {
    const escaped = escapeHtml(rawContent);
    // Highlight inline invite codes formatted like "Code: ABC123"
    return escaped.replace(/\bCode:\s*([A-Z0-9]{4,20})\b/g, (match, code) => {
      return `
        <span class="mt-2 inline-flex flex-wrap items-center gap-1.5 bg-slate-950/60 border border-indigo-400/35 rounded-lg px-2.5 py-1.5 align-middle">
          <span class="font-mono text-xs font-bold text-amber-300 tracking-wider">Code: ${code}</span>
          <button type="button" onclick="copyChatCode('${code}', this)" class="text-[10px] font-semibold bg-slate-800 hover:bg-slate-700 text-slate-200 px-2 py-0.5 rounded-md transition">Copy</button>
          <button type="button" onclick="joinFromChat('${code}', this)" class="text-[10px] font-semibold bg-emerald-600 hover:bg-emerald-500 text-white px-2 py-0.5 rounded-md transition">Join</button>
        </span>`;
    });
  }

  window.copyChatCode = async (code, btn) => {
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(code);
      } else {
        const temp = document.createElement("textarea");
        temp.value = code;
        document.body.appendChild(temp);
        temp.select();
        document.execCommand("copy");
        document.body.removeChild(temp);
      }
      if (btn) {
        const orig = btn.textContent;
        btn.textContent = "Copied!";
        setTimeout(() => {
          btn.textContent = orig;
        }, 1800);
      }
    } catch (err) {
      showToast(`Code: ${code}`);
    }
  };

  window.joinFromChat = async (code, btn) => {
    if (btn) btn.disabled = true;
    try {
      const res = await fetch("/api/challenges/join", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code, user_id: currentUser.id })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        showToast(data.error || "Could not join challenge.");
        return;
      }
      showToast(`Joined "${data.title}"!`);
      await fetchState();
    } catch (err) {
      showToast("Network error while joining challenge.");
    } finally {
      if (btn) btn.disabled = false;
    }
  };

  function renderMessages() {
    const container = document.getElementById("chatMessages");
    if (!activeMessages.length) {
      container.innerHTML = `<div class="h-full flex items-center justify-center text-xs text-slate-500 text-center">No messages yet. Say hi or share a challenge invite!</div>`;
      return;
    }

    const myId = Number(currentUser.id);
    container.innerHTML = activeMessages
      .map((m) => {
        const isMine = Number(m.sender_id) === myId;
        const timeStr = formatChatTime(m.created_at);
        return `
          <div class="flex ${isMine ? "justify-end" : "justify-start"}">
            <div class="max-w-[82%] sm:max-w-[75%] rounded-2xl px-4 py-2.5 text-sm leading-relaxed break-words ${
              isMine
                ? "bg-gradient-to-br from-indigo-600 to-purple-600 text-white rounded-br-md shadow-md shadow-indigo-500/20"
                : "bg-slate-800/80 border border-slate-700/60 text-slate-100 rounded-bl-md"
            }">
              <div class="whitespace-pre-wrap">${renderMessageContentHtml(m.content)}</div>
              <p class="text-[10px] mt-1 ${isMine ? "text-indigo-200/80 text-right" : "text-slate-400"}">${escapeHtml(timeStr)}</p>
            </div>
          </div>`;
      })
      .join("");
  }

  function closeInvitePopover() {
    const popover = document.getElementById("invitePopover");
    if (popover) popover.classList.add("hidden");
  }

  function renderInvitePopover() {
    const list = document.getElementById("invitePopoverList");
    const myId = Number(currentUser.id);
    const joinedIds = new Set(
      appData.challenge_members
        .filter((m) => Number(m.user_id) === myId)
        .map((m) => Number(m.challenge_id))
    );
    const myAndJoined = appData.challenges.filter(
      (ch) => Number(ch.created_by) === myId || joinedIds.has(Number(ch.id))
    );

    if (myAndJoined.length === 0) {
      list.innerHTML = `<p class="text-xs text-slate-400 text-center py-3">No challenges to share yet. Create one first!</p>`;
      return;
    }

    list.innerHTML = myAndJoined
      .map(
        (ch) => `
        <button type="button" onclick="shareChallengeInvite(${ch.id})" class="w-full text-left bg-slate-900/80 hover:bg-indigo-500/15 border border-slate-800 hover:border-indigo-500/40 rounded-xl px-3 py-2 flex items-center justify-between gap-2 transition">
          <div class="min-w-0">
            <p class="text-xs font-semibold text-white truncate">${escapeHtml(ch.title)}</p>
            <p class="text-[10px] text-slate-400 truncate">${escapeHtml(ch.category)} • ${ch.duration}d</p>
          </div>
          <span class="font-mono text-[11px] font-bold text-amber-300 shrink-0">${escapeHtml(ch.code)}</span>
        </button>`
      )
      .join("");
  }

  window.shareChallengeInvite = async (challengeId) => {
    if (!activeFriendId) return;
    const ch = appData.challenges.find((c) => Number(c.id) === Number(challengeId));
    if (!ch) return;

    closeInvitePopover();
    const content = `🔥 Join my challenge "${ch.title}" (${ch.duration} days)! Code: ${ch.code}`;
    try {
      const res = await fetch("/api/messages", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          sender_id: currentUser.id,
          receiver_id: activeFriendId,
          content
        })
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        showToast(data.error || "Could not share invite.");
        return;
      }
      await fetchMessages(activeFriendId, { scrollToBottom: true });
    } catch (err) {
      showToast("Network error while sharing invite.");
    }
  };

  document.getElementById("toggleInvitePopoverBtn").addEventListener("click", () => {
    const popover = document.getElementById("invitePopover");
    if (popover.classList.contains("hidden")) {
      renderInvitePopover();
      popover.classList.remove("hidden");
      lucide.createIcons();
    } else {
      closeInvitePopover();
    }
  });

  document.getElementById("closeInvitePopoverBtn").addEventListener("click", closeInvitePopover);

  document.getElementById("addFriendForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const input = document.getElementById("friendEmailInput");
    const msgEl = document.getElementById("friendRequestMsg");
    const email = input.value.trim().toLowerCase();

    const showMsg = (text, isError) => {
      msgEl.textContent = text;
      msgEl.className = `text-xs ${isError ? "text-rose-400" : "text-emerald-400"}`;
    };

    if (!email) return showMsg("Please enter an email address.", true);

    try {
      const res = await fetch("/api/friends/request", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ requester_id: currentUser.id, email })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        return showMsg(data.error || "Could not send friend request.", true);
      }
      input.value = "";
      showMsg(data.message || "Friend request sent!", false);
      await fetchFriends({ silent: true });
    } catch (err) {
      showMsg("Network error while sending request.", true);
    }
  });

  document.getElementById("chatRefreshBtn").addEventListener("click", async () => {
    if (!activeFriendId) return;
    const btn = document.getElementById("chatRefreshBtn");
    const icon = btn.querySelector("svg, i");
    if (icon) icon.classList.add("animate-spin");
    try {
      await fetchMessages(activeFriendId, { scrollToBottom: true });
      await fetchFriends({ silent: true });
    } finally {
      const latestIcon = btn.querySelector("svg, i");
      if (latestIcon) latestIcon.classList.remove("animate-spin");
    }
  });

  document.getElementById("chatUnfriendBtn").addEventListener("click", async () => {
    if (!activeFriendId) return;
    const friend = (friendsData.friends || []).find((f) => Number(f.id) === Number(activeFriendId));
    if (!friend) return;

    const confirmed = await showConfirmModal({
      title: "Remove Friend?",
      message: `Unfriend ${friend.name}? You can add them again later.`,
      confirmText: "Unfriend",
      variant: "danger"
    });
    if (!confirmed) return;

    try {
      const res = await fetch(`/api/friends/${friend.friendship_id}?user_id=${currentUser.id}`, {
        method: "DELETE"
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        showToast(data.error || "Could not remove friend.");
        return;
      }
      activeFriendId = null;
      activeMessages = [];
      document.getElementById("chatActiveView").classList.add("hidden");
      document.getElementById("chatEmptyState").classList.remove("hidden");
      closeInvitePopover();
      showToast(`Removed ${friend.name} from friends.`);
      await fetchFriends({ silent: true });
    } catch (err) {
      showToast("Network error while removing friend.");
    }
  });

  document.getElementById("chatForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!activeFriendId) return;
    const input = document.getElementById("chatMessageInput");
    const content = input.value.trim();
    if (!content) return;

    input.value = "";
    try {
      const res = await fetch("/api/messages", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          sender_id: currentUser.id,
          receiver_id: activeFriendId,
          content
        })
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        showToast(data.error || "Failed to send message.");
        input.value = content;
        return;
      }
      await fetchMessages(activeFriendId, { scrollToBottom: true });
    } catch (err) {
      showToast("Network error while sending message.");
      input.value = content;
    }
  });

  window.refreshFeed = async (btn) => {
    const icon = btn ? btn.querySelector("svg, i") : null;
    if (btn) btn.disabled = true;
    if (icon) icon.classList.add("animate-spin");
    try {
      await fetchFriends({ silent: true });
      await fetchState();
      showToast("Feed updated!");
    } finally {
      if (btn) btn.disabled = false;
      const latestIcon = btn ? btn.querySelector("svg, i") : null;
      if (latestIcon) latestIcon.classList.remove("animate-spin");
    }
  };

  window.setFeedFilter = (filter) => {
    feedFilter = filter;
    renderFeedSection();
  };

  document.querySelectorAll(".lb-scope-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      leaderboardScope = btn.dataset.scope;
      document.querySelectorAll(".lb-scope-btn").forEach((b) => {
        const isActive = b.dataset.scope === leaderboardScope;
        b.className = isActive
          ? "lb-scope-btn px-3 py-1.5 rounded-lg text-xs font-semibold transition bg-gradient-to-r from-indigo-600 to-purple-600 text-white shadow-sm"
          : "lb-scope-btn px-3 py-1.5 rounded-lg text-xs font-semibold transition text-slate-400 hover:text-white";
      });
      renderLeaderboardSection();
    });
  });

  window.refreshLeaderboard = async (btn) => {
    const icon = btn ? btn.querySelector("svg, i") : null;
    if (btn) btn.disabled = true;
    if (icon) icon.classList.add("animate-spin");
    try {
      await fetchFriends({ silent: true });
      await fetchState();
      showToast("Leaderboard updated!");
    } finally {
      if (btn) btn.disabled = false;
      const latestIcon = btn ? btn.querySelector("svg, i") : null;
      if (latestIcon) latestIcon.classList.remove("animate-spin");
    }
  };

  // Tabs
  document.querySelectorAll(".nav-btn").forEach((btn) => {
    btn.addEventListener("click", () => window.switchTab(btn.dataset.tab));
  });

  // Category quick-fill chips
  document.querySelectorAll(".category-chip").forEach((chip) => {
    chip.addEventListener("click", () => {
      const input = document.getElementById("newCategory");
      input.value = chip.dataset.category;
      input.focus();
    });
  });

  // Duration pill selector
  function resetDurationPills() {
    selectedDuration = 7;
    isCustomDuration = false;
    document.querySelectorAll(".duration-pill").forEach((p) => {
      p.classList.toggle("active", p.dataset.duration === "7");
    });
    const customWrap = document.getElementById("customDurationWrap");
    const customInput = document.getElementById("customDuration");
    customWrap.classList.add("hidden");
    customInput.value = "";
  }

  document.querySelectorAll(".duration-pill").forEach((pill) => {
    pill.addEventListener("click", () => {
      document.querySelectorAll(".duration-pill").forEach((p) => p.classList.remove("active"));
      pill.classList.add("active");

      const val = pill.dataset.duration;
      const customWrap = document.getElementById("customDurationWrap");
      const customInput = document.getElementById("customDuration");

      if (val === "custom") {
        isCustomDuration = true;
        customWrap.classList.remove("hidden");
        customInput.focus();
      } else {
        isCustomDuration = false;
        selectedDuration = Number(val);
        customWrap.classList.add("hidden");
      }
    });
  });

  // Invite banner copy & dismiss
  function showInviteBanner(title, code) {
    latestInviteCode = code;
    document.getElementById("inviteBannerTitle").textContent = title;
    document.getElementById("inviteBannerCode").textContent = code;
    document.getElementById("copyInviteLabel").textContent = "Copy Code";
    document.getElementById("inviteBanner").classList.remove("hidden");
    lucide.createIcons();
  }

  document.getElementById("copyInviteBtn").addEventListener("click", async () => {
    if (!latestInviteCode) return;
    const labelEl = document.getElementById("copyInviteLabel");
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(latestInviteCode);
      } else {
        const temp = document.createElement("textarea");
        temp.value = latestInviteCode;
        document.body.appendChild(temp);
        temp.select();
        document.execCommand("copy");
        document.body.removeChild(temp);
      }
      labelEl.textContent = "Copied!";
      setTimeout(() => {
        labelEl.textContent = "Copy Code";
      }, 2000);
    } catch (err) {
      showToast(`Code: ${latestInviteCode}`);
    }
  });

  document.getElementById("dismissInviteBtn").addEventListener("click", () => {
    document.getElementById("inviteBanner").classList.add("hidden");
  });

  function renderChallengeCard(ch, badgeType, isCheckedInToday) {
    const pct = Math.min(100, Math.round((ch.progress / ch.duration) * 100));
    const isCompleted = ch.progress >= ch.duration;
    const badgeHtml =
      badgeType === "creator"
        ? `<span class="px-2 py-0.5 rounded-full bg-indigo-500/20 text-indigo-300 border border-indigo-500/30 font-semibold text-[11px]">Creator</span>`
        : `<span class="px-2 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300 border border-emerald-500/30 font-semibold text-[11px]">Joined</span>`;
    const descriptionHtml = ch.description
      ? `<p class="text-xs text-slate-300/90 leading-relaxed">${escapeHtml(ch.description)}</p>`
      : "";

    let actionBtnHtml = `<button type="button" onclick="checkIn(${ch.id}, this)" class="w-full bg-slate-800/80 hover:bg-gradient-to-r hover:from-indigo-600 hover:to-purple-600 text-white text-sm font-medium py-2.5 rounded-xl transition">Check In Today (+20 pts)</button>`;
    if (isCompleted) {
      actionBtnHtml = `<button type="button" disabled class="w-full bg-amber-500/15 text-amber-300 border border-amber-500/30 cursor-not-allowed text-sm font-medium py-2.5 rounded-xl">🏆 Challenge Completed!</button>`;
    } else if (isCheckedInToday) {
      actionBtnHtml = `<button type="button" disabled class="w-full bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 cursor-not-allowed text-sm font-medium py-2.5 rounded-xl">✓ Checked In Today — See you tomorrow!</button>`;
    }

    const rightActionBtnHtml =
      badgeType === "creator"
        ? `<button type="button" onclick="deleteChallenge(${ch.id})" title="Delete challenge" aria-label="Delete challenge" class="text-slate-400 hover:text-rose-400 hover:bg-rose-500/10 p-1.5 rounded-lg transition"><i data-lucide="trash-2" class="w-4 h-4"></i></button>`
        : `<button type="button" onclick="leaveChallenge(${ch.id})" title="Leave challenge" aria-label="Leave challenge" class="text-slate-400 hover:text-amber-400 hover:bg-amber-500/10 p-1.5 rounded-lg transition"><i data-lucide="log-out" class="w-4 h-4"></i></button>`;

    return `
      <div class="glass-card p-5 rounded-2xl space-y-3">
        <div class="flex items-center justify-between gap-2 text-xs">
          <div class="flex items-center gap-2 min-w-0">
            <span class="px-2.5 py-1 rounded-full bg-slate-800 text-indigo-300 font-medium truncate">${escapeHtml(ch.category)}</span>
            ${badgeHtml}
          </div>
          <div class="flex items-center gap-1.5 shrink-0">
            <span class="font-mono text-slate-400">Code: ${escapeHtml(ch.code)}</span>
            ${rightActionBtnHtml}
          </div>
        </div>
        <div>
          <h4 class="text-lg font-bold text-white">${escapeHtml(ch.title)}</h4>
          ${descriptionHtml}
        </div>
        <p class="text-xs text-slate-400">Day ${ch.progress} of ${ch.duration} (${pct}%)</p>
        <div class="w-full bg-slate-900 h-2.5 rounded-full overflow-hidden">
          <div class="bg-gradient-to-r from-indigo-500 via-purple-500 to-pink-500 h-2.5 rounded-full transition-all" style="width:${pct}%"></div>
        </div>
        ${actionBtnHtml}
      </div>`;
  }

  function renderAll() {
    const displayName = currentUser.name || currentUser.email || "Player";
    document.getElementById("sidebarUser").textContent = displayName;
    document.getElementById("welcomeName").textContent = displayName.split(" ")[0];
    document.getElementById("statStreak").textContent = currentUser.streak || 0;
    document.getElementById("statPoints").textContent = currentUser.points || 0;

    // Split challenges into "My Challenges" vs "Joined Challenges"
    const myId = Number(currentUser.id);
    const joinedChallengeIds = new Set(
      appData.challenge_members
        .filter((m) => Number(m.user_id) === myId)
        .map((m) => Number(m.challenge_id))
    );

    const myChallenges = appData.challenges.filter((ch) => Number(ch.created_by) === myId);
    const joinedChallenges = appData.challenges.filter(
      (ch) => joinedChallengeIds.has(Number(ch.id)) && Number(ch.created_by) !== myId
    );
    const checkedInTodayIds = new Set(
      (appData.todayCheckins || [])
        .filter((c) => Number(c.user_id) === myId)
        .map((c) => Number(c.challenge_id))
    );

    document.getElementById("statChallenges").textContent =
      myChallenges.length + joinedChallenges.length;
    document.getElementById("myChallengesCount").textContent = myChallenges.length;
    document.getElementById("joinedChallengesCount").textContent = joinedChallenges.length;

    // My Challenges grid
    const myChallengesGrid = document.getElementById("myChallengesGrid");
    if (myChallenges.length === 0) {
      myChallengesGrid.innerHTML = `
        <div class="glass-card p-8 rounded-2xl text-center lg:col-span-2 space-y-2">
          <p class="text-lg font-bold text-white">No challenges yet — create your first one!</p>
          <p class="text-sm text-slate-400">Open the <button type="button" onclick="switchTab('create')" class="text-indigo-400 hover:text-indigo-300 underline cursor-pointer font-medium transition">Create Challenge</button> tab to get started.</p>
        </div>`;
    } else {
      myChallengesGrid.innerHTML = myChallenges
        .map((ch) => renderChallengeCard(ch, "creator", checkedInTodayIds.has(Number(ch.id))))
        .join("");
    }

    // Joined Challenges grid
    const joinedChallengesGrid = document.getElementById("joinedChallengesGrid");
    if (joinedChallenges.length === 0) {
      joinedChallengesGrid.innerHTML = `
        <div class="glass-card p-6 rounded-2xl text-center lg:col-span-2 space-y-1.5">
          <p class="text-sm font-semibold text-white">You haven't joined any challenges yet</p>
          <p class="text-xs text-slate-400">Have an invite code from a friend? Head to <button type="button" onclick="switchTab('create')" class="text-emerald-400 hover:text-emerald-300 underline cursor-pointer font-medium transition">Join by Invite Code</button> to team up.</p>
        </div>`;
    } else {
      joinedChallengesGrid.innerHTML = joinedChallenges
        .map((ch) => renderChallengeCard(ch, "joined", checkedInTodayIds.has(Number(ch.id))))
        .join("");
    }

    renderFeedSection();
    renderLeaderboardSection();
    lucide.createIcons();
  }

  function getDateGroupLabel(timestamp) {
    if (!timestamp) return "Earlier";
    const d = new Date(timestamp);
    if (Number.isNaN(d.getTime())) return "Earlier";
    const now = new Date();
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const target = new Date(d.getFullYear(), d.getMonth(), d.getDate());
    const diffDays = Math.round((today - target) / 86400000);
    if (diffDays === 0) return "Today";
    if (diffDays === 1) return "Yesterday";
    return d.toLocaleDateString([], { month: "short", day: "numeric" });
  }

  function renderFeedSection() {
    const filterBar = document.getElementById("feedFilterBar");
    const feedContainer = document.getElementById("feedContainer");
    if (!filterBar || !feedContainer) return;

    const myId = Number(currentUser.id);
    const friends = friendsData.friends || [];
    const friendIds = new Set(friends.map((f) => Number(f.id)));

    // Reset filter if a selected friend was removed
    if (feedFilter.startsWith("friend:")) {
      const selectedId = Number(feedFilter.split(":")[1]);
      if (!friendIds.has(selectedId)) feedFilter = "all";
    }

    const basePills = [
      { key: "me", label: "My Check-Ins" },
      { key: "all", label: "All" }
    ];

    const baseHtml = basePills
      .map((p) => {
        const active = feedFilter === p.key;
        return `<button type="button" onclick="setFeedFilter('${p.key}')" class="duration-pill ${active ? "active" : ""} text-xs font-semibold px-3 py-1.5 rounded-full cursor-pointer transition">${p.label}</button>`;
      })
      .join("");

    const friendPillsHtml = friends
      .map((f) => {
        const key = `friend:${f.id}`;
        const active = feedFilter === key;
        const firstName = (f.name || "Friend").split(" ")[0];
        return `<button type="button" onclick="setFeedFilter('${key}')" class="duration-pill ${active ? "active" : ""} text-xs font-semibold px-3 py-1.5 rounded-full cursor-pointer inline-flex items-center gap-1.5 transition">
          <span class="w-2 h-2 rounded-full ${escapeHtml(f.color || "bg-indigo-500")}"></span>
          ${escapeHtml(firstName)}
        </button>`;
      })
      .join("");

    filterBar.innerHTML = baseHtml + friendPillsHtml;

    let filteredFeed = appData.feed || [];
    if (feedFilter === "me") {
      filteredFeed = filteredFeed.filter((p) => Number(p.user_id) === myId);
    } else if (feedFilter.startsWith("friend:")) {
      const targetId = Number(feedFilter.split(":")[1]);
      filteredFeed = filteredFeed.filter((p) => Number(p.user_id) === targetId);
    }

    if (filteredFeed.length === 0) {
      let emptyTitle = "No check-ins yet";
      let emptySub = "Complete a daily check-in on a challenge to post your first update here.";
      if (feedFilter === "me") {
        emptyTitle = "You haven't checked in yet";
        emptySub = "Head to the Dashboard and check in on a challenge!";
      } else if (feedFilter.startsWith("friend:")) {
        emptyTitle = "No check-ins from this friend yet";
        emptySub = "Send them a message in Friends & Chat to cheer them on!";
      }

      feedContainer.innerHTML = `
        <div class="glass-card p-6 rounded-2xl text-center space-y-1.5">
          <p class="text-sm font-bold text-white">${escapeHtml(emptyTitle)}</p>
          <p class="text-xs text-slate-400">${escapeHtml(emptySub)}</p>
        </div>`;
      return;
    }

    // Group posts by date label
    const groups = [];
    const groupMap = new Map();
    for (const post of filteredFeed) {
      const label = getDateGroupLabel(post.created_at);
      if (!groupMap.has(label)) {
        const group = { label, posts: [] };
        groupMap.set(label, group);
        groups.push(group);
      }
      groupMap.get(label).posts.push(post);
    }

    feedContainer.innerHTML = groups
      .map(
        (g) => `
        <div class="space-y-2.5">
          <p class="text-[11px] font-bold uppercase tracking-wider text-slate-400 px-1">${escapeHtml(g.label)}</p>
          <div class="grid grid-cols-1 md:grid-cols-2 gap-3.5">
          ${g.posts
            .map((p) => {
              const timeStr = formatChatTime(p.created_at);
              const isMine = Number(p.user_id) === myId;
              const cheerCount = Number(p.cheers || 0);
              const cheered = Boolean(p.cheered_by_me);
              const cheerControlHtml = isMine
                ? `<span class="mt-2.5 text-xs ${cheerCount === 0 ? "text-slate-500" : "text-slate-400"} inline-flex items-center gap-1">👏 ${cheerCount} ${cheerCount === 1 ? "cheer" : "cheers"}</span>`
                : `<button type="button" onclick="cheer(${p.id}, this)" class="mt-2.5 text-xs font-medium px-3 py-1 rounded-full transition ${
                    cheered
                      ? "bg-amber-500/20 text-amber-300 border border-amber-400/40 shadow-sm shadow-amber-500/20 hover:bg-amber-500/30"
                      : "bg-slate-800/80 text-slate-300 border border-slate-700/60 hover:bg-indigo-600/30 hover:text-indigo-200 hover:border-indigo-500/40"
                  }">👏 ${cheered ? "Cheered" : "Cheer"} (${cheerCount})</button>`;
              return `
              <div class="glass-card p-3.5 sm:p-4 rounded-2xl flex items-start gap-3">
                <div class="w-9 h-9 rounded-full ${escapeHtml(p.author_color || "bg-indigo-500")} flex items-center justify-center font-bold text-sm text-white shrink-0">${escapeHtml((p.author_name || "?").charAt(0).toUpperCase())}</div>
                <div class="flex-1 min-w-0">
                  <div class="flex items-start justify-between gap-2">
                    <div class="flex flex-wrap items-center gap-1.5 min-w-0">
                      <span class="text-sm font-semibold text-white">${escapeHtml(p.author_name)}</span>
                      <span class="text-[11px] font-medium px-2 py-0.5 rounded-full bg-indigo-500/15 text-indigo-300 border border-indigo-500/25 truncate">${escapeHtml(p.challenge_title)}</span>
                    </div>
                    <span class="text-[11px] text-slate-400 shrink-0">${escapeHtml(timeStr)}</span>
                  </div>
                  <p class="text-sm text-slate-300 mt-1 leading-snug">${escapeHtml(p.note)}</p>
                  ${cheerControlHtml}
                </div>
              </div>`;
            })
            .join("")}
          </div>
        </div>`
      )
      .join("");
  }

  function renderLeaderboardSection() {
    const leaderboardList = document.getElementById("leaderboardList");
    const chartCanvas = document.getElementById("pointsChart");
    if (!leaderboardList || !chartCanvas) return;

    const myId = Number(currentUser.id);
    const friends = friendsData.friends || [];
    const friendIds = new Set(friends.map((f) => Number(f.id)));

    let rankedUsers = appData.users || [];
    if (leaderboardScope === "friends") {
      rankedUsers = rankedUsers.filter(
        (u) => Number(u.id) === myId || friendIds.has(Number(u.id))
      );
    }

    if (rankedUsers.length === 0) {
      leaderboardList.innerHTML = `
        <div class="text-center py-6 space-y-1">
          <p class="text-sm font-semibold text-white">No players on the leaderboard yet</p>
          <p class="text-xs text-slate-400">Register and complete check-ins to start ranking.</p>
        </div>`;
    } else {
      const noFriendsHint =
        leaderboardScope === "friends" && friends.length === 0
          ? `<p class="text-xs text-slate-400 bg-slate-900/50 border border-slate-800/70 rounded-xl px-3 py-2 text-center">No friends yet — add friends in <button type="button" onclick="switchTab('friends')" class="text-indigo-400 hover:text-indigo-300 underline font-medium">Friends &amp; Chat</button> to compete together!</p>`
          : "";

      leaderboardList.innerHTML =
        noFriendsHint +
        rankedUsers
          .map(
            (u, i) => `
            <div class="flex justify-between items-center bg-slate-900/60 p-3.5 rounded-xl border border-slate-800/60">
              <span class="text-sm font-semibold"><span class="${i === 0 ? "text-amber-400" : "text-slate-400"} mr-2">#${i + 1}</span>${escapeHtml(u.name)}${Number(u.id) === myId ? ' <span class="text-[10px] text-indigo-300 ml-1">(You)</span>' : ""}</span>
              <span class="text-sm font-bold text-emerald-400">${u.points} pts</span>
            </div>`
          )
          .join("");
    }

    // Chart.js empty state handling
    const chartWrapper = chartCanvas.parentElement;
    let emptyChartMsg = document.getElementById("pointsChartEmpty");
    if (chartInstance) {
      chartInstance.destroy();
      chartInstance = null;
    }

    const topUsers = rankedUsers.slice(0, 10);
    if (topUsers.length === 0) {
      chartCanvas.classList.add("hidden");
      if (!emptyChartMsg) {
        emptyChartMsg = document.createElement("div");
        emptyChartMsg.id = "pointsChartEmpty";
        emptyChartMsg.className = "h-[220px] flex items-center justify-center text-sm text-slate-400 text-center";
        emptyChartMsg.textContent = "No points data to display yet.";
        chartWrapper.appendChild(emptyChartMsg);
      }
      emptyChartMsg.classList.remove("hidden");
    } else {
      chartCanvas.classList.remove("hidden");
      if (emptyChartMsg) emptyChartMsg.classList.add("hidden");
      const ctx = chartCanvas.getContext("2d");
      chartInstance = new Chart(ctx, {
        type: "bar",
        data: {
          labels: topUsers.map((u) => (u.name || "User").split(" ")[0]),
          datasets: [
            {
              data: topUsers.map((u) => u.points),
              backgroundColor: [
                "#6366f1",
                "#10b981",
                "#f59e0b",
                "#0ea5e9",
                "#ec4899",
                "#8b5cf6",
                "#14b8a6",
                "#f43f5e",
                "#3b82f6",
                "#a855f7"
              ],
              borderRadius: 10
            }
          ]
        },
        options: {
          plugins: { legend: { display: false } },
          scales: {
            x: { ticks: { color: "#94a3b8" }, grid: { display: false } },
            y: { beginAtZero: true, ticks: { color: "#94a3b8" }, grid: { color: "rgba(148,163,184,0.1)" } }
          }
        }
      });
    }
  }

  window.refreshChallenges = async (btn) => {
    const icon = btn ? btn.querySelector("svg, i") : null;
    if (btn) btn.disabled = true;
    if (icon) icon.classList.add("animate-spin");
    const minSpin = new Promise((resolve) => setTimeout(resolve, 300));
    try {
      await Promise.all([fetchState(), minSpin]);
    } finally {
      if (btn) btn.disabled = false;
      const latestIcon = btn ? btn.querySelector("svg, i") : null;
      if (latestIcon) latestIcon.classList.remove("animate-spin");
    }
  };

  window.checkIn = async (challenge_id, btn) => {
    if (btn) {
      btn.disabled = true;
      btn.classList.add("opacity-70", "cursor-not-allowed");
    }
    try {
      const res = await fetch("/api/checkin", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ user_id: currentUser.id, challenge_id })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        showToast(data.error || "Could not save check-in.");
        await fetchState();
        return;
      }
      confetti({ particleCount: 70, spread: 60, origin: { y: 0.7 } });
      showToast("Saved to MySQL database! +20 pts");
      await fetchState();
    } catch (err) {
      showToast("Could not save check-in.");
      await fetchState();
    }
  };

  function showConfirmModal({ title, message, confirmText = "Confirm", variant = "danger" }) {
    return new Promise((resolve) => {
      const modal = document.getElementById("confirmModal");
      const iconWrap = document.getElementById("confirmModalIconWrap");
      const titleEl = document.getElementById("confirmModalTitle");
      const messageEl = document.getElementById("confirmModalMessage");
      const cancelBtn = document.getElementById("confirmModalCancel");
      const acceptBtn = document.getElementById("confirmModalAccept");

      titleEl.textContent = title;
      messageEl.textContent = message;
      acceptBtn.textContent = confirmText;

      if (variant === "danger") {
        iconWrap.className = "w-11 h-11 rounded-xl flex items-center justify-center shrink-0 bg-rose-500/15 text-rose-400 border border-rose-500/30";
        iconWrap.innerHTML = `<i data-lucide="trash-2" class="w-5 h-5"></i>`;
        acceptBtn.className = "bg-rose-600 hover:bg-rose-500 text-white shadow-lg shadow-rose-500/20 px-4 py-2.5 rounded-xl text-sm font-semibold transition";
      } else {
        iconWrap.className = "w-11 h-11 rounded-xl flex items-center justify-center shrink-0 bg-indigo-500/15 text-indigo-300 border border-indigo-500/30";
        iconWrap.innerHTML = `<i data-lucide="log-out" class="w-5 h-5"></i>`;
        acceptBtn.className = "bg-indigo-600 hover:bg-indigo-500 text-white shadow-lg shadow-indigo-500/20 px-4 py-2.5 rounded-xl text-sm font-semibold transition";
      }

      lucide.createIcons();
      modal.classList.remove("hidden");

      const cleanup = (result) => {
        modal.classList.add("hidden");
        acceptBtn.removeEventListener("click", onAccept);
        cancelBtn.removeEventListener("click", onCancel);
        modal.removeEventListener("click", onBackdrop);
        document.removeEventListener("keydown", onKeydown);
        resolve(result);
      };

      const onAccept = () => cleanup(true);
      const onCancel = () => cleanup(false);
      const onBackdrop = (e) => {
        if (e.target === modal) cleanup(false);
      };
      const onKeydown = (e) => {
        if (e.key === "Escape") cleanup(false);
      };

      acceptBtn.addEventListener("click", onAccept);
      cancelBtn.addEventListener("click", onCancel);
      modal.addEventListener("click", onBackdrop);
      document.addEventListener("keydown", onKeydown);
    });
  }

  window.deleteChallenge = async (id) => {
    const ch = appData.challenges.find((c) => Number(c.id) === Number(id));
    const title = ch ? ch.title : "this challenge";
    const otherParticipantsCount = (appData.challenge_members || []).filter(
      (m) => Number(m.challenge_id) === Number(id) && Number(m.user_id) !== Number(currentUser.id)
    ).length;

    const confirmed = await showConfirmModal(
      otherParticipantsCount > 0
        ? {
            title: "Remove Challenge?",
            message:
              "Remove this challenge from your dashboard? Friends who joined will keep their challenge and progress.",
            confirmText: "Remove for Me",
            variant: "default"
          }
        : {
            title: "Delete Challenge?",
            message: `Delete "${title}"?`,
            confirmText: "Delete",
            variant: "danger"
          }
    );
    if (!confirmed) return;

    try {
      const res = await fetch(`/api/challenges/${id}?user_id=${currentUser.id}`, {
        method: "DELETE"
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        showToast(data.error || "Could not delete challenge.");
        return;
      }
      showToast(data.message || "Challenge deleted.");
      await fetchState();
    } catch (err) {
      showToast("Network error while deleting challenge.");
    }
  };

  window.leaveChallenge = async (id) => {
    const ch = appData.challenges.find((c) => Number(c.id) === Number(id));
    const title = ch ? ch.title : "this challenge";
    const confirmed = await showConfirmModal({
      title: "Leave Challenge?",
      message: `Leave "${title}"? You can rejoin anytime with the invite code.`,
      confirmText: "Leave",
      variant: "default"
    });
    if (!confirmed) return;

    try {
      const res = await fetch(`/api/challenges/${id}/leave?user_id=${currentUser.id}`, {
        method: "DELETE"
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        showToast(data.error || "Could not leave challenge.");
        return;
      }
      showToast("Left challenge.");
      await fetchState();
    } catch (err) {
      showToast("Network error while leaving challenge.");
    }
  };

  window.cheer = async (id, btn) => {
    if (btn) btn.disabled = true;
    try {
      const res = await fetch(`/api/feed/${id}/cheer`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ feed_id: id, user_id: currentUser.id })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        showToast(data.error || "Could not update cheer.");
        return;
      }
      const post = (appData.feed || []).find((p) => Number(p.id) === Number(id));
      if (post) {
        post.cheers = data.cheers;
        post.cheered_by_me = data.cheered;
      }
      renderFeedSection();
    } catch (err) {
      showToast("Could not update cheer.");
    } finally {
      if (btn) btn.disabled = false;
    }
  };

  // Create Challenge submit handler
  document.getElementById("createChallengeForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const errEl = document.getElementById("createError");
    errEl.classList.add("hidden");

    const title = document.getElementById("newTitle").value.trim();
    const description = document.getElementById("newDescription").value.trim();
    const category = document.getElementById("newCategory").value.trim();
    const duration = isCustomDuration
      ? Number(document.getElementById("customDuration").value)
      : selectedDuration;

    const showErr = (msg) => {
      errEl.textContent = msg;
      errEl.classList.remove("hidden");
    };

    if (!title) return showErr("Challenge title is required.");
    if (!category) return showErr("Category is required.");
    if (category.length > 50) return showErr("Category must be 50 characters or fewer.");
    if (!Number.isInteger(duration) || duration < 1 || duration > 365) {
      return showErr("Duration must be a whole number between 1 and 365 days.");
    }

    try {
      const res = await fetch("/api/challenges", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title,
          description: description || null,
          category,
          duration,
          user_id: currentUser.id
        })
      });
      const created = await res.json();
      if (!res.ok) {
        return showErr(created.error || "Failed to create challenge.");
      }

      e.target.reset();
      resetDurationPills();
      await fetchState();
      window.switchTab("dashboard");
      showInviteBanner(created.title, created.code);
      showToast(`Challenge created! Code: ${created.code}`);
    } catch (err) {
      showErr("Network error while creating challenge.");
    }
  });

  // Join by Invite Code submit handler
  document.getElementById("joinChallengeForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const msgEl = document.getElementById("joinMessage");
    const codeInput = document.getElementById("joinCode");
    const code = codeInput.value.trim().toUpperCase();

    const showMsg = (text, isError) => {
      msgEl.textContent = text;
      msgEl.className = `text-xs ${isError ? "text-rose-400" : "text-emerald-400"}`;
    };

    if (!code) {
      return showMsg("Please enter an invite code.", true);
    }

    try {
      const res = await fetch("/api/challenges/join", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code, user_id: currentUser.id })
      });
      const data = await res.json();
      if (!res.ok) {
        return showMsg(data.error || "Could not join challenge.", true);
      }

      showMsg(`Joined "${data.title}"!`, false);
      codeInput.value = "";
      await fetchState();
      showToast(`Joined "${data.title}"!`);
      window.switchTab("dashboard");
    } catch (err) {
      showMsg("Network error while joining challenge.", true);
    }
  });

  fetchState();
  fetchFriends({ silent: true });
}
