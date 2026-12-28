require("dotenv").config();

const express = require("express");
const mysql = require("mysql2/promise");
const bcrypt = require("bcryptjs");
const cors = require("cors");
const crypto = require("crypto");
const path = require("path");

const app = express();
const PORT = Number(process.env.PORT) || 3000;

const DB_HOST = process.env.DB_HOST || "localhost";
const DB_PORT = Number(process.env.DB_PORT) || 3306;
const DB_USER = process.env.DB_USER || "root";
const DB_PASSWORD = process.env.DB_PASSWORD || "";
const DB_NAME = process.env.DB_NAME || "habitduel";

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const SPECIAL_CHAR_REGEX = /[!@#$%^&*(),.?":{}|<>_\-\\/\[\];'`~+=]/;
const HEX_REGEX = /^[0-9a-f]+$/i;

// Load AES-256-GCM encryption key for chat messages (64 hex chars = 32 bytes)
let MESSAGE_ENCRYPTION_KEY = null;
const rawEncKey = (process.env.MESSAGE_ENCRYPTION_KEY || "").trim();
if (/^[0-9a-f]{64}$/i.test(rawEncKey)) {
  MESSAGE_ENCRYPTION_KEY = Buffer.from(rawEncKey, "hex");
} else {
  console.warn(
    "[WARN] MESSAGE_ENCRYPTION_KEY is missing or invalid in .env (expected 64-char hex string). Generating a temporary key — set a permanent key in .env so messages stay readable across restarts."
  );
  MESSAGE_ENCRYPTION_KEY = crypto.randomBytes(32);
}

function encryptMessage(plainText) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", MESSAGE_ENCRYPTION_KEY, iv);
  const encrypted = Buffer.concat([cipher.update(String(plainText), "utf8"), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return `${iv.toString("hex")}:${authTag.toString("hex")}:${encrypted.toString("hex")}`;
}

function decryptMessage(cipherText) {
  if (typeof cipherText !== "string") return "";
  const parts = cipherText.split(":");
  // Fallback gracefully for legacy unencrypted plain-text rows
  if (parts.length !== 3) return cipherText;
  const [ivHex, authTagHex, encryptedHex] = parts;
  if (
    ivHex.length !== 24 ||
    authTagHex.length !== 32 ||
    !HEX_REGEX.test(ivHex) ||
    !HEX_REGEX.test(authTagHex) ||
    (encryptedHex.length > 0 && !HEX_REGEX.test(encryptedHex))
  ) {
    return cipherText;
  }
  try {
    const iv = Buffer.from(ivHex, "hex");
    const authTag = Buffer.from(authTagHex, "hex");
    const encrypted = Buffer.from(encryptedHex, "hex");
    const decipher = crypto.createDecipheriv("aes-256-gcm", MESSAGE_ENCRYPTION_KEY, iv);
    decipher.setAuthTag(authTag);
    const decrypted = Buffer.concat([decipher.update(encrypted), decipher.final()]);
    return decrypted.toString("utf8");
  } catch (err) {
    console.error("Message decryption failed:", err.message);
    return "[Unable to decrypt]";
  }
}

app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, "public")));

let pool;

async function initDatabase() {
  // 1. Connect without selecting a database first
  const bootstrapConn = await mysql.createConnection({
    host: DB_HOST,
    port: DB_PORT,
    user: DB_USER,
    password: DB_PASSWORD,
    allowPublicKeyRetrieval: true
  });

  try {
    await bootstrapConn.query(
      `CREATE DATABASE IF NOT EXISTS ${mysql.escapeId(DB_NAME)} CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`
    );
  } finally {
    await bootstrapConn.end();
  }

  // 2. Create connection pool scoped to DB_NAME
  pool = mysql.createPool({
    host: DB_HOST,
    port: DB_PORT,
    user: DB_USER,
    password: DB_PASSWORD,
    database: DB_NAME,
    waitForConnections: true,
    connectionLimit: 10,
    queueLimit: 0,
    allowPublicKeyRetrieval: true
  });

  // 3. Create schema tables (NO seed data)
  await pool.query(`
    CREATE TABLE IF NOT EXISTS users (
      id INT AUTO_INCREMENT PRIMARY KEY,
      email VARCHAR(255) UNIQUE NOT NULL,
      name VARCHAR(100) NOT NULL,
      password VARCHAR(255) NOT NULL,
      streak INT DEFAULT 0,
      points INT DEFAULT 0,
      color VARCHAR(50) DEFAULT 'bg-indigo-500',
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS challenges (
      id INT AUTO_INCREMENT PRIMARY KEY,
      title VARCHAR(255) NOT NULL,
      description TEXT NULL,
      category VARCHAR(50) NOT NULL,
      duration INT NOT NULL,
      progress INT DEFAULT 0,
      code VARCHAR(20) UNIQUE NOT NULL,
      created_by INT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT fk_challenges_created_by
        FOREIGN KEY (created_by) REFERENCES users(id)
        ON DELETE SET NULL
    )
  `);

  // Safely add description column if challenges table already existed without it
  const [descCols] = await pool.query("SHOW COLUMNS FROM challenges LIKE 'description'");
  if (descCols.length === 0) {
    await pool.query("ALTER TABLE challenges ADD COLUMN description TEXT NULL AFTER title");
  }

  await pool.query(`
    CREATE TABLE IF NOT EXISTS challenge_members (
      id INT AUTO_INCREMENT PRIMARY KEY,
      user_id INT NOT NULL,
      challenge_id INT NOT NULL,
      joined_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      UNIQUE KEY unique_member (user_id, challenge_id),
      CONSTRAINT fk_challenge_members_user_id
        FOREIGN KEY (user_id) REFERENCES users(id)
        ON DELETE CASCADE,
      CONSTRAINT fk_challenge_members_challenge_id
        FOREIGN KEY (challenge_id) REFERENCES challenges(id)
        ON DELETE CASCADE
    )
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS feed (
      id INT AUTO_INCREMENT PRIMARY KEY,
      user_id INT NOT NULL,
      challenge_title VARCHAR(255) NOT NULL,
      note TEXT NOT NULL,
      cheers INT DEFAULT 0,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT fk_feed_user_id
        FOREIGN KEY (user_id) REFERENCES users(id)
        ON DELETE CASCADE
    )
  `);

  // Safely ensure feed has user_id and created_at columns
  const [feedUserCols] = await pool.query("SHOW COLUMNS FROM feed LIKE 'user_id'");
  if (feedUserCols.length === 0) {
    await pool.query("ALTER TABLE feed ADD COLUMN user_id INT NULL AFTER id");
  }
  const [feedCreatedCols] = await pool.query("SHOW COLUMNS FROM feed LIKE 'created_at'");
  if (feedCreatedCols.length === 0) {
    await pool.query("ALTER TABLE feed ADD COLUMN created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP");
  }

  await pool.query(`
    CREATE TABLE IF NOT EXISTS feed_cheers (
      id INT AUTO_INCREMENT PRIMARY KEY,
      feed_id INT NOT NULL,
      user_id INT NOT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      UNIQUE KEY unique_cheer (feed_id, user_id),
      CONSTRAINT fk_feed_cheers_feed_id
        FOREIGN KEY (feed_id) REFERENCES feed(id)
        ON DELETE CASCADE,
      CONSTRAINT fk_feed_cheers_user_id
        FOREIGN KEY (user_id) REFERENCES users(id)
        ON DELETE CASCADE
    )
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS checkins (
      id INT AUTO_INCREMENT PRIMARY KEY,
      user_id INT NOT NULL,
      challenge_id INT NOT NULL,
      checkin_date DATE NOT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      UNIQUE KEY unique_daily_checkin (user_id, challenge_id, checkin_date),
      CONSTRAINT fk_checkins_user_id
        FOREIGN KEY (user_id) REFERENCES users(id)
        ON DELETE CASCADE,
      CONSTRAINT fk_checkins_challenge_id
        FOREIGN KEY (challenge_id) REFERENCES challenges(id)
        ON DELETE CASCADE
    )
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS friendships (
      id INT AUTO_INCREMENT PRIMARY KEY,
      requester_id INT NOT NULL,
      receiver_id INT NOT NULL,
      status ENUM('pending', 'accepted', 'declined') DEFAULT 'pending',
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      UNIQUE KEY unique_pair (requester_id, receiver_id),
      CONSTRAINT fk_friendships_requester_id
        FOREIGN KEY (requester_id) REFERENCES users(id)
        ON DELETE CASCADE,
      CONSTRAINT fk_friendships_receiver_id
        FOREIGN KEY (receiver_id) REFERENCES users(id)
        ON DELETE CASCADE
    )
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS messages (
      id INT AUTO_INCREMENT PRIMARY KEY,
      sender_id INT NOT NULL,
      receiver_id INT NOT NULL,
      content TEXT NOT NULL,
      is_read TINYINT(1) DEFAULT 0,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT fk_messages_sender_id
        FOREIGN KEY (sender_id) REFERENCES users(id)
        ON DELETE CASCADE,
      CONSTRAINT fk_messages_receiver_id
        FOREIGN KEY (receiver_id) REFERENCES users(id)
        ON DELETE CASCADE
    )
  `);

  // Safely add is_read column if messages table already existed without it
  const [readCols] = await pool.query("SHOW COLUMNS FROM messages LIKE 'is_read'");
  if (readCols.length === 0) {
    await pool.query("ALTER TABLE messages ADD COLUMN is_read TINYINT(1) DEFAULT 0 AFTER content");
  }

  console.log(`Connected to MySQL database (${DB_NAME})`);
}

function toSafeUser(user) {
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    streak: user.streak,
    points: user.points,
    color: user.color
  };
}

// REGISTER (Email + Full Name + Password + Confirm Password)
app.post("/api/register", async (req, res) => {
  try {
    const { email, name, password, confirmPassword } = req.body || {};

    if (!email || !name || !password || !confirmPassword) {
      return res.status(400).json({ error: "All fields are required." });
    }

    const normalizedEmail = String(email).trim().toLowerCase();
    const trimmedName = String(name).trim();

    if (!EMAIL_REGEX.test(normalizedEmail)) {
      return res.status(400).json({ error: "Please enter a valid email address." });
    }

    if (!trimmedName) {
      return res.status(400).json({ error: "Please enter your full name." });
    }

    if (String(password).length < 8) {
      return res.status(400).json({ error: "Password must be at least 8 characters long." });
    }

    if (!SPECIAL_CHAR_REGEX.test(String(password))) {
      return res.status(400).json({ error: "Password must contain at least 1 special character." });
    }

    if (password !== confirmPassword) {
      return res.status(400).json({ error: "Passwords do not match." });
    }

    const [existing] = await pool.execute(
      "SELECT id FROM users WHERE email = ?",
      [normalizedEmail]
    );
    if (existing.length > 0) {
      return res.status(400).json({ error: "That email is already registered. Please sign in." });
    }

    const hash = await bcrypt.hash(String(password), 10);
    const colors = [
      "bg-indigo-500",
      "bg-emerald-500",
      "bg-pink-500",
      "bg-violet-500",
      "bg-sky-500"
    ];
    const randomColor = colors[Math.floor(Math.random() * colors.length)];

    const [result] = await pool.execute(
      "INSERT INTO users (email, name, password, streak, points, color) VALUES (?, ?, ?, 0, 0, ?)",
      [normalizedEmail, trimmedName, hash, randomColor]
    );

    return res.status(201).json({
      id: result.insertId,
      email: normalizedEmail,
      name: trimmedName,
      streak: 0,
      points: 0,
      color: randomColor
    });
  } catch (err) {
    if (err && err.code === "ER_DUP_ENTRY") {
      return res.status(400).json({ error: "That email is already registered. Please sign in." });
    }
    console.error("Register error:", err.message);
    return res.status(500).json({ error: "Internal server error." });
  }
});

// LOGIN (Email + Password)
app.post("/api/login", async (req, res) => {
  try {
    const { email, password } = req.body || {};

    if (!email || !password) {
      return res.status(400).json({ error: "Please enter both email and password." });
    }

    const normalizedEmail = String(email).trim().toLowerCase();
    const [rows] = await pool.execute(
      "SELECT id, email, name, password, streak, points, color FROM users WHERE email = ?",
      [normalizedEmail]
    );

    if (rows.length === 0) {
      return res.status(401).json({ error: "Invalid email or password." });
    }

    const user = rows[0];
    const match = await bcrypt.compare(String(password), user.password);
    if (!match) {
      return res.status(401).json({ error: "Invalid email or password." });
    }

    return res.json(toSafeUser(user));
  } catch (err) {
    console.error("Login error:", err.message);
    return res.status(500).json({ error: "Internal server error." });
  }
});

// GET FULL APP STATE
app.get("/api/state", async (req, res) => {
  try {
    const reqUserId = Number(req.query.user_id) || 0;

    const [users] = await pool.execute(
      "SELECT id, email, name, streak, points, color FROM users ORDER BY points DESC, id ASC"
    );
    const [challenges] = await pool.execute(
      "SELECT * FROM challenges ORDER BY id DESC"
    );
    const [feedRows] = await pool.execute(
      `SELECT
         f.id,
         f.user_id,
         f.challenge_title,
         f.note,
         f.created_at,
         u.name AS author_name,
         u.color AS author_color,
         (SELECT COUNT(*) FROM feed_cheers fc WHERE fc.feed_id = f.id) AS cheers,
         EXISTS(SELECT 1 FROM feed_cheers fc2 WHERE fc2.feed_id = f.id AND fc2.user_id = ?) AS cheered_by_me
       FROM feed f
       JOIN users u ON f.user_id = u.id
       ORDER BY f.id DESC`,
      [reqUserId]
    );
    const feed = feedRows.map((row) => ({
      ...row,
      cheers: Number(row.cheers || 0),
      cheered_by_me: Boolean(row.cheered_by_me)
    }));
    const [challenge_members] = await pool.execute(
      "SELECT id, user_id, challenge_id, joined_at FROM challenge_members ORDER BY id ASC"
    );
    const [todayCheckins] = await pool.execute(
      "SELECT user_id, challenge_id FROM checkins WHERE checkin_date = CURDATE()"
    );

    return res.json({ users, challenges, feed, challenge_members, todayCheckins });
  } catch (err) {
    console.error("State error:", err.message);
    return res.status(500).json({ error: "Failed to load application state." });
  }
});

// Helper: verify two users are accepted friends
async function areAcceptedFriends(userA, userB) {
  const [rows] = await pool.execute(
    `SELECT id FROM friendships
     WHERE status = 'accepted'
       AND ((requester_id = ? AND receiver_id = ?) OR (requester_id = ? AND receiver_id = ?))
     LIMIT 1`,
    [userA, userB, userB, userA]
  );
  return rows.length > 0;
}

// GET FRIENDS, PENDING REQUESTS & UNREAD COUNTS
app.get("/api/friends/:userId", async (req, res) => {
  try {
    const userId = Number(req.params.userId);
    if (!Number.isInteger(userId) || userId <= 0) {
      return res.status(400).json({ error: "Invalid user ID." });
    }

    const [friends] = await pool.execute(
      `SELECT
         f.id AS friendship_id,
         u.id,
         u.name,
         u.email,
         u.color,
         u.streak,
         u.points,
         (SELECT COUNT(*) FROM messages m
          WHERE m.sender_id = u.id AND m.receiver_id = ? AND m.is_read = 0) AS unread_count
       FROM friendships f
       JOIN users u
         ON u.id = CASE WHEN f.requester_id = ? THEN f.receiver_id ELSE f.requester_id END
       WHERE f.status = 'accepted'
         AND (f.requester_id = ? OR f.receiver_id = ?)
       ORDER BY unread_count DESC, u.name ASC`,
      [userId, userId, userId, userId]
    );

    const [incoming] = await pool.execute(
      `SELECT f.id AS friendship_id, u.id, u.name, u.email, u.color
       FROM friendships f
       JOIN users u ON u.id = f.requester_id
       WHERE f.receiver_id = ? AND f.status = 'pending'
       ORDER BY f.id DESC`,
      [userId]
    );

    const [outgoing] = await pool.execute(
      `SELECT f.id AS friendship_id, u.id, u.name, u.email, u.color
       FROM friendships f
       JOIN users u ON u.id = f.receiver_id
       WHERE f.requester_id = ? AND f.status = 'pending'
       ORDER BY f.id DESC`,
      [userId]
    );

    return res.json({ friends, incoming, outgoing });
  } catch (err) {
    console.error("Get friends error:", err.message);
    return res.status(500).json({ error: "Failed to load friends." });
  }
});

// SEND FRIEND REQUEST BY EMAIL
app.post("/api/friends/request", async (req, res) => {
  try {
    const { requester_id, email } = req.body || {};
    const requesterId = Number(requester_id);
    const normalizedEmail = typeof email === "string" ? email.trim().toLowerCase() : "";

    if (!Number.isInteger(requesterId) || requesterId <= 0) {
      return res.status(400).json({ error: "Invalid requester ID." });
    }
    if (!normalizedEmail || !EMAIL_REGEX.test(normalizedEmail)) {
      return res.status(400).json({ error: "Please enter a valid email address." });
    }

    const [users] = await pool.execute(
      "SELECT id, name, email FROM users WHERE email = ?",
      [normalizedEmail]
    );
    if (users.length === 0) {
      return res.status(404).json({ error: "No HabitDuel account found with that email." });
    }

    const targetUser = users[0];
    if (Number(targetUser.id) === requesterId) {
      return res.status(400).json({ error: "You can't add yourself as a friend." });
    }

    const [existing] = await pool.execute(
      `SELECT * FROM friendships
       WHERE (requester_id = ? AND receiver_id = ?) OR (requester_id = ? AND receiver_id = ?)
       LIMIT 1`,
      [requesterId, targetUser.id, targetUser.id, requesterId]
    );

    if (existing.length > 0) {
      const row = existing[0];
      if (row.status === "accepted") {
        return res.status(400).json({ error: "You're already friends!" });
      }
      if (row.status === "pending") {
        return res.status(400).json({ error: "A friend request is already pending." });
      }
      // Previously declined -> reset to pending with current requester/receiver
      await pool.execute(
        "UPDATE friendships SET requester_id = ?, receiver_id = ?, status = 'pending', created_at = CURRENT_TIMESTAMP WHERE id = ?",
        [requesterId, targetUser.id, row.id]
      );
      return res.json({ success: true, message: "Friend request sent!" });
    }

    await pool.execute(
      "INSERT INTO friendships (requester_id, receiver_id, status) VALUES (?, ?, 'pending')",
      [requesterId, targetUser.id]
    );

    return res.status(201).json({ success: true, message: "Friend request sent!" });
  } catch (err) {
    if (err && err.code === "ER_DUP_ENTRY") {
      return res.status(400).json({ error: "A friend request is already pending." });
    }
    console.error("Friend request error:", err.message);
    return res.status(500).json({ error: "Failed to send friend request." });
  }
});

// RESPOND TO FRIEND REQUEST (accept / decline)
app.post("/api/friends/respond", async (req, res) => {
  try {
    const { friendship_id, user_id, action } = req.body || {};
    const friendshipId = Number(friendship_id);
    const userId = Number(user_id);

    if (!Number.isInteger(friendshipId) || friendshipId <= 0 || !Number.isInteger(userId) || userId <= 0) {
      return res.status(400).json({ error: "Invalid request parameters." });
    }
    if (action !== "accept" && action !== "decline") {
      return res.status(400).json({ error: "Action must be 'accept' or 'decline'." });
    }

    const [rows] = await pool.execute(
      "SELECT * FROM friendships WHERE id = ?",
      [friendshipId]
    );
    if (rows.length === 0) {
      return res.status(404).json({ error: "Friend request not found." });
    }

    const row = rows[0];
    if (Number(row.receiver_id) !== userId) {
      return res.status(403).json({ error: "You are not authorized to respond to this request." });
    }
    if (row.status !== "pending") {
      return res.status(400).json({ error: "This request has already been handled." });
    }

    const newStatus = action === "accept" ? "accepted" : "declined";
    await pool.execute(
      "UPDATE friendships SET status = ? WHERE id = ?",
      [newStatus, friendshipId]
    );

    return res.json({ success: true, status: newStatus });
  } catch (err) {
    console.error("Friend respond error:", err.message);
    return res.status(500).json({ error: "Failed to respond to friend request." });
  }
});

// UNFRIEND
app.delete("/api/friends/:friendshipId", async (req, res) => {
  try {
    const friendshipId = Number(req.params.friendshipId);
    const userId = Number((req.body && req.body.user_id) || req.query.user_id);

    if (!Number.isInteger(friendshipId) || friendshipId <= 0 || !Number.isInteger(userId) || userId <= 0) {
      return res.status(400).json({ error: "Invalid request parameters." });
    }

    const [rows] = await pool.execute(
      "SELECT * FROM friendships WHERE id = ?",
      [friendshipId]
    );
    if (rows.length === 0) {
      return res.status(404).json({ error: "Friendship not found." });
    }

    const row = rows[0];
    if (Number(row.requester_id) !== userId && Number(row.receiver_id) !== userId) {
      return res.status(403).json({ error: "You are not authorized to remove this friend." });
    }

    await pool.execute("DELETE FROM friendships WHERE id = ?", [friendshipId]);
    return res.json({ success: true });
  } catch (err) {
    console.error("Unfriend error:", err.message);
    return res.status(500).json({ error: "Failed to remove friend." });
  }
});

// GET 1-ON-1 MESSAGES & MARK AS READ
app.get("/api/messages/:userId/:friendId", async (req, res) => {
  try {
    const userId = Number(req.params.userId);
    const friendId = Number(req.params.friendId);

    if (!Number.isInteger(userId) || userId <= 0 || !Number.isInteger(friendId) || friendId <= 0) {
      return res.status(400).json({ error: "Invalid user IDs." });
    }

    const friends = await areAcceptedFriends(userId, friendId);
    if (!friends) {
      return res.status(403).json({ error: "You can only view messages with accepted friends." });
    }

    await pool.execute(
      "UPDATE messages SET is_read = 1 WHERE sender_id = ? AND receiver_id = ? AND is_read = 0",
      [friendId, userId]
    );

    const [messages] = await pool.execute(
      `SELECT id, sender_id, receiver_id, content, is_read, created_at
       FROM messages
       WHERE (sender_id = ? AND receiver_id = ?) OR (sender_id = ? AND receiver_id = ?)
       ORDER BY created_at ASC, id ASC`,
      [userId, friendId, friendId, userId]
    );

    const decryptedMessages = messages.map((row) => ({
      ...row,
      content: decryptMessage(row.content)
    }));

    return res.json({ messages: decryptedMessages });
  } catch (err) {
    console.error("Get messages error:", err.message);
    return res.status(500).json({ error: "Failed to load messages." });
  }
});

// SEND 1-ON-1 MESSAGE
app.post("/api/messages", async (req, res) => {
  try {
    const { sender_id, receiver_id, content } = req.body || {};
    const senderId = Number(sender_id);
    const receiverId = Number(receiver_id);
    const trimmedContent = typeof content === "string" ? content.trim() : "";

    if (!Number.isInteger(senderId) || senderId <= 0 || !Number.isInteger(receiverId) || receiverId <= 0) {
      return res.status(400).json({ error: "Valid sender_id and receiver_id are required." });
    }
    if (!trimmedContent) {
      return res.status(400).json({ error: "Message cannot be empty." });
    }
    if (trimmedContent.length > 1000) {
      return res.status(400).json({ error: "Message must be 1000 characters or fewer." });
    }

    const friends = await areAcceptedFriends(senderId, receiverId);
    if (!friends) {
      return res.status(403).json({ error: "You can only message accepted friends." });
    }

    const encryptedContent = encryptMessage(trimmedContent);

    const [result] = await pool.execute(
      "INSERT INTO messages (sender_id, receiver_id, content, is_read) VALUES (?, ?, ?, 0)",
      [senderId, receiverId, encryptedContent]
    );

    const [rows] = await pool.execute(
      "SELECT id, sender_id, receiver_id, content, is_read, created_at FROM messages WHERE id = ?",
      [result.insertId]
    );

    return res.status(201).json({
      ...rows[0],
      content: trimmedContent
    });
  } catch (err) {
    console.error("Send message error:", err.message);
    return res.status(500).json({ error: "Failed to send message." });
  }
});

function generateInviteCode(length = 6) {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let result = "";
  for (let i = 0; i < length; i++) {
    result += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return result;
}

// CREATE CHALLENGE
app.post("/api/challenges", async (req, res) => {
  const conn = await pool.getConnection();
  try {
    const { title, description, category, duration, user_id } = req.body || {};

    const trimmedTitle = typeof title === "string" ? title.trim() : "";
    const trimmedCategory = typeof category === "string" ? category.trim() : "";
    const trimmedDescription =
      typeof description === "string" && description.trim() ? description.trim() : null;
    const numericDuration = Number(duration);
    const numericUserId = Number(user_id);

    if (!trimmedTitle) {
      return res.status(400).json({ error: "Challenge title is required." });
    }
    if (!trimmedCategory) {
      return res.status(400).json({ error: "Category is required." });
    }
    if (trimmedCategory.length > 50) {
      return res.status(400).json({ error: "Category must be 50 characters or fewer." });
    }
    if (!Number.isInteger(numericDuration) || numericDuration < 1 || numericDuration > 365) {
      return res.status(400).json({ error: "Duration must be a whole number between 1 and 365 days." });
    }
    if (!Number.isInteger(numericUserId) || numericUserId <= 0) {
      return res.status(400).json({ error: "A valid user_id is required." });
    }

    await conn.beginTransaction();

    let insertResult = null;
    let code = "";
    const maxAttempts = 8;

    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      code = generateInviteCode(6);
      try {
        const [result] = await conn.execute(
          "INSERT INTO challenges (title, description, category, duration, progress, code, created_by) VALUES (?, ?, ?, ?, 0, ?, ?)",
          [trimmedTitle, trimmedDescription, trimmedCategory, numericDuration, code, numericUserId]
        );
        insertResult = result;
        break;
      } catch (err) {
        if (err && err.code === "ER_DUP_ENTRY" && attempt < maxAttempts - 1) {
          continue;
        }
        throw err;
      }
    }

    await conn.execute(
      "INSERT INTO challenge_members (user_id, challenge_id) VALUES (?, ?)",
      [numericUserId, insertResult.insertId]
    );

    await conn.commit();

    return res.status(201).json({
      id: insertResult.insertId,
      title: trimmedTitle,
      description: trimmedDescription,
      category: trimmedCategory,
      duration: numericDuration,
      progress: 0,
      code,
      created_by: numericUserId
    });
  } catch (err) {
    await conn.rollback();
    console.error("Create challenge error:", err.message);
    return res.status(500).json({ error: "Failed to create challenge." });
  } finally {
    conn.release();
  }
});

// JOIN CHALLENGE BY INVITE CODE
app.post("/api/challenges/join", async (req, res) => {
  try {
    const { code, user_id } = req.body || {};
    const normalizedCode = typeof code === "string" ? code.trim().toUpperCase() : "";
    const numericUserId = Number(user_id);

    if (!normalizedCode) {
      return res.status(400).json({ error: "Please enter an invite code." });
    }
    if (!Number.isInteger(numericUserId) || numericUserId <= 0) {
      return res.status(400).json({ error: "A valid user_id is required." });
    }

    const [rows] = await pool.execute(
      "SELECT * FROM challenges WHERE code = ?",
      [normalizedCode]
    );

    if (rows.length === 0) {
      return res.status(404).json({ error: `No challenge found with code "${normalizedCode}".` });
    }

    const challenge = rows[0];

    if (Number(challenge.created_by) === numericUserId) {
      return res.status(400).json({ error: "You created this challenge, so you're already a member." });
    }

    const [existingMember] = await pool.execute(
      "SELECT id FROM challenge_members WHERE user_id = ? AND challenge_id = ?",
      [numericUserId, challenge.id]
    );

    if (existingMember.length > 0) {
      return res.status(400).json({ error: "You have already joined this challenge." });
    }

    await pool.execute(
      "INSERT INTO challenge_members (user_id, challenge_id) VALUES (?, ?)",
      [numericUserId, challenge.id]
    );

    return res.json(challenge);
  } catch (err) {
    if (err && err.code === "ER_DUP_ENTRY") {
      return res.status(400).json({ error: "You have already joined this challenge." });
    }
    console.error("Join challenge error:", err.message);
    return res.status(500).json({ error: "Failed to join challenge." });
  }
});

// DELETE CHALLENGE (creator only — transfers ownership if other members have joined)
app.delete("/api/challenges/:id", async (req, res) => {
  const conn = await pool.getConnection();
  try {
    const challengeId = Number(req.params.id);
    const userId = Number((req.body && req.body.user_id) || req.query.user_id);

    if (!Number.isInteger(challengeId) || challengeId <= 0) {
      return res.status(400).json({ error: "Invalid challenge ID." });
    }
    if (!Number.isInteger(userId) || userId <= 0) {
      return res.status(400).json({ error: "A valid user_id is required." });
    }

    await conn.beginTransaction();

    const [rows] = await conn.execute(
      "SELECT id, created_by FROM challenges WHERE id = ? FOR UPDATE",
      [challengeId]
    );
    if (rows.length === 0) {
      await conn.rollback();
      return res.status(404).json({ error: "Challenge not found." });
    }

    if (Number(rows[0].created_by) !== userId) {
      await conn.rollback();
      return res.status(403).json({ error: "Only the creator can delete this challenge." });
    }

    const [otherMembers] = await conn.execute(
      `SELECT user_id FROM challenge_members
       WHERE challenge_id = ? AND user_id != ?
       ORDER BY joined_at ASC, id ASC`,
      [challengeId, userId]
    );

    if (otherMembers.length > 0) {
      const nextOwnerId = otherMembers[0].user_id;
      await conn.execute(
        "DELETE FROM challenge_members WHERE challenge_id = ? AND user_id = ?",
        [challengeId, userId]
      );
      await conn.execute(
        "UPDATE challenges SET created_by = ? WHERE id = ?",
        [nextOwnerId, challengeId]
      );
      await conn.commit();
      return res.json({
        success: true,
        mode: "left",
        message: "Removed from your dashboard. Friends who joined can continue!"
      });
    }

    await conn.execute("DELETE FROM challenges WHERE id = ?", [challengeId]);
    await conn.commit();
    return res.json({
      success: true,
      mode: "deleted",
      message: "Challenge deleted."
    });
  } catch (err) {
    await conn.rollback();
    console.error("Delete challenge error:", err.message);
    return res.status(500).json({ error: "Failed to delete challenge." });
  } finally {
    conn.release();
  }
});

// LEAVE CHALLENGE (joined member)
app.delete("/api/challenges/:id/leave", async (req, res) => {
  try {
    const challengeId = Number(req.params.id);
    const userId = Number((req.body && req.body.user_id) || req.query.user_id);

    if (!Number.isInteger(challengeId) || challengeId <= 0) {
      return res.status(400).json({ error: "Invalid challenge ID." });
    }
    if (!Number.isInteger(userId) || userId <= 0) {
      return res.status(400).json({ error: "A valid user_id is required." });
    }

    const [result] = await pool.execute(
      "DELETE FROM challenge_members WHERE challenge_id = ? AND user_id = ?",
      [challengeId, userId]
    );

    if (result.affectedRows === 0) {
      return res.status(404).json({ error: "You are not a member of this challenge." });
    }

    return res.json({ success: true });
  } catch (err) {
    console.error("Leave challenge error:", err.message);
    return res.status(500).json({ error: "Failed to leave challenge." });
  }
});

// DAILY CHECK-IN (strict once-per-day per user per challenge)
app.post("/api/checkin", async (req, res) => {
  const conn = await pool.getConnection();
  try {
    const { user_id, challenge_id, note } = req.body || {};
    const numericUserId = Number(user_id);
    const numericChallengeId = Number(challenge_id);

    if (!Number.isInteger(numericUserId) || numericUserId <= 0 || !Number.isInteger(numericChallengeId) || numericChallengeId <= 0) {
      return res.status(400).json({ error: "user_id and challenge_id are required." });
    }

    await conn.beginTransaction();

    const [rows] = await conn.execute(
      "SELECT * FROM challenges WHERE id = ? FOR UPDATE",
      [numericChallengeId]
    );
    if (rows.length === 0) {
      await conn.rollback();
      return res.status(404).json({ error: "Challenge not found." });
    }

    const ch = rows[0];
    if (ch.progress >= ch.duration) {
      await conn.rollback();
      return res.status(400).json({ error: "Challenge already completed!" });
    }

    try {
      await conn.execute(
        "INSERT INTO checkins (user_id, challenge_id, checkin_date) VALUES (?, ?, CURDATE())",
        [numericUserId, numericChallengeId]
      );
    } catch (insertErr) {
      if (insertErr && insertErr.code === "ER_DUP_ENTRY") {
        await conn.rollback();
        return res.status(400).json({
          error: "You already checked in for this challenge today! Come back tomorrow."
        });
      }
      throw insertErr;
    }

    const newProgress = Math.min(ch.duration, ch.progress + 1);
    const feedNote = note
      ? String(note).trim()
      : `Completed Day ${newProgress} check-in for "${ch.title}"!`;

    await conn.execute(
      "UPDATE challenges SET progress = ? WHERE id = ?",
      [newProgress, numericChallengeId]
    );
    await conn.execute(
      "UPDATE users SET streak = streak + 1, points = points + 20 WHERE id = ?",
      [numericUserId]
    );
    await conn.execute(
      "INSERT INTO feed (user_id, challenge_title, note, cheers) VALUES (?, ?, ?, 0)",
      [numericUserId, ch.title, feedNote]
    );

    await conn.commit();
    return res.json({ success: true, newProgress });
  } catch (err) {
    await conn.rollback();
    console.error("Check-in error:", err.message);
    return res.status(500).json({ error: "Failed to record check-in." });
  } finally {
    conn.release();
  }
});

// TOGGLE CHEER POST (1 cheer per user per post)
async function handleToggleCheer(req, res) {
  try {
    const feedId = Number(req.params.id || (req.body && req.body.feed_id));
    const userId = Number(req.body && req.body.user_id);

    if (!Number.isInteger(feedId) || feedId <= 0 || !Number.isInteger(userId) || userId <= 0) {
      return res.status(400).json({ error: "Valid feed_id and user_id are required." });
    }

    const [feedCheck] = await pool.execute("SELECT id, user_id FROM feed WHERE id = ?", [feedId]);
    if (feedCheck.length === 0) {
      return res.status(404).json({ error: "Feed post not found." });
    }
    if (Number(feedCheck[0].user_id) === userId) {
      return res.status(400).json({ error: "You can't cheer your own check-in!" });
    }

    const [existing] = await pool.execute(
      "SELECT id FROM feed_cheers WHERE feed_id = ? AND user_id = ?",
      [feedId, userId]
    );

    let cheered = false;
    if (existing.length > 0) {
      await pool.execute("DELETE FROM feed_cheers WHERE id = ?", [existing[0].id]);
      cheered = false;
    } else {
      await pool.execute(
        "INSERT INTO feed_cheers (feed_id, user_id) VALUES (?, ?)",
        [feedId, userId]
      );
      cheered = true;
    }

    const [countRows] = await pool.execute(
      "SELECT COUNT(*) AS cnt FROM feed_cheers WHERE feed_id = ?",
      [feedId]
    );
    const cheers = Number((countRows[0] && countRows[0].cnt) || 0);

    await pool.execute("UPDATE feed SET cheers = ? WHERE id = ?", [cheers, feedId]);

    return res.json({ success: true, cheered, cheers });
  } catch (err) {
    console.error("Cheer toggle error:", err.message);
    return res.status(500).json({ error: "Failed to toggle cheer." });
  }
}

app.post("/api/cheer", handleToggleCheer);
app.post("/api/feed/:id/cheer", handleToggleCheer);

async function startServer() {
  try {
    await initDatabase();
    app.listen(PORT, () => {
      console.log(`HabitDuel running at http://localhost:${PORT}`);
    });
  } catch (err) {
    console.error("Failed to start server:", err.message);
    process.exit(1);
  }
}

startServer();
