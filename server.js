const express = require("express");
const sqlite3 = require("sqlite3").verbose();
const bcrypt = require("bcryptjs");
const cors = require("cors");
const path = require("path");

const app = express();
const PORT = 3000;

app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, "public")));

// Connect to SQLite Database
const db = new sqlite3.Database("./habitduel.db", (err) => {
  if (err) console.error("DB Error:", err.message);
  else console.log("Connected to SQLite database (habitduel.db)");
});

// Create Tables & Seed 25 Users (NO roll column)
db.serialize(() => {
  db.run(`CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT UNIQUE NOT NULL,
    password TEXT NOT NULL,
    streak INTEGER DEFAULT 0,
    points INTEGER DEFAULT 0,
    color TEXT DEFAULT 'bg-indigo-500'
  )`);

  db.run(`CREATE TABLE IF NOT EXISTS challenges (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    category TEXT NOT NULL,
    duration INTEGER NOT NULL,
    progress INTEGER DEFAULT 0,
    code TEXT UNIQUE NOT NULL,
    created_by INTEGER
  )`);

  db.run(`CREATE TABLE IF NOT EXISTS feed (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    challenge_title TEXT NOT NULL,
    note TEXT NOT NULL,
    cheers INTEGER DEFAULT 0,
    created_at TEXT DEFAULT (datetime('now', 'localtime'))
  )`);

  // Seed 25 users (default password for everyone: "1234567")
  db.get("SELECT COUNT(*) AS count FROM users", async (err, row) => {
    if (row && row.count === 0) {
      const hash = await bcrypt.hash("1234567", 10);
      const people = [
        ["Khushi Jena", 6, 140, "bg-indigo-500"],
        ["Janhavi Botke", 5, 120, "bg-emerald-500"],
        ["Shraddha Desai", 4, 95, "bg-amber-500"],
        ["Bhavisha Dhopte", 3, 80, "bg-rose-500"],
        ["Ruchi Barbhaya", 4, 100, "bg-sky-500"],
        ["Aarav Sharma", 7, 160, "bg-violet-500"],
        ["Reena Verma", 5, 115, "bg-pink-500"],
        ["Rubra Patel", 3, 75, "bg-cyan-500"],
        ["Sumit Nair", 6, 130, "bg-teal-500"],
        ["Dhruv Mehta", 8, 175, "bg-blue-500"],
        ["Unnati Joshi", 4, 90, "bg-fuchsia-500"],
        ["Simran Kaur", 6, 135, "bg-purple-500"],
        ["Nishant Rao", 5, 110, "bg-lime-500"],
        ["Priya Kulkarni", 4, 85, "bg-indigo-500"],
        ["Rohan Deshmukh", 3, 70, "bg-emerald-500"],
        ["Ananya Iyer", 7, 150, "bg-amber-500"],
        ["Kabir Malhotra", 2, 55, "bg-rose-500"],
        ["Sneha Pawar", 5, 125, "bg-sky-500"],
        ["Aditya More", 4, 90, "bg-violet-500"],
        ["Meera Bansal", 6, 145, "bg-pink-500"],
        ["Tanvi Chavan", 3, 65, "bg-cyan-500"],
        ["Varun Kapoor", 5, 105, "bg-teal-500"],
        ["Neha Tiwari", 4, 95, "bg-blue-500"],
        ["Karan Saxena", 6, 130, "bg-fuchsia-500"],
        ["Isha Gupta", 7, 155, "bg-purple-500"]
      ];

      const stmt = db.prepare(
        "INSERT OR IGNORE INTO users (name, password, streak, points, color) VALUES (?, ?, ?, ?, ?)"
      );
      people.forEach(([name, streak, points, color]) => {
        stmt.run(name, hash, streak, points, color);
      });
      stmt.finalize();
      console.log("Seeded 25 users with password: 1234567");
    }
  });

  db.get("SELECT COUNT(*) AS count FROM challenges", (err, row) => {
    if (row && row.count === 0) {
      const stmt = db.prepare(
        "INSERT INTO challenges (title, category, duration, progress, code, created_by) VALUES (?, ?, ?, ?, ?, ?)"
      );
      stmt.run("Code 1 Hour Daily", "Coding", 21, 6, "CODE26", 1);
      stmt.run("Read 15 Pages", "Reading", 14, 4, "READ14", 2);
      stmt.run("Drink 3L Water", "Wellness", 7, 5, "AQUA07", 5);
      stmt.finalize();
    }
  });

  db.get("SELECT COUNT(*) AS count FROM feed", (err, row) => {
    if (row && row.count === 0) {
      const stmt = db.prepare(
        "INSERT INTO feed (user_id, challenge_title, note, cheers) VALUES (?, ?, ?, ?)"
      );
      stmt.run(1, "Code 1 Hour Daily", "Completed REST API routing practice in Express.js!", 4);
      stmt.run(6, "Code 1 Hour Daily", "Solved 3 array problems today!", 6);
      stmt.run(10, "Read 15 Pages", "Finished Chapter 2 of Clean Code.", 3);
      stmt.finalize();
    }
  });
});

// REGISTER (Name + Password ONLY)
app.post("/api/register", async (req, res) => {
  const { name, password } = req.body;
  if (!name || !password) {
    return res.status(400).json({ error: "Please enter both Name and Password." });
  }

  const hash = await bcrypt.hash(password, 10);
  const colors = ["bg-indigo-500", "bg-emerald-500", "bg-pink-500", "bg-violet-500", "bg-sky-500"];
  const randomColor = colors[Math.floor(Math.random() * colors.length)];

  db.run(
    "INSERT INTO users (name, password, streak, points, color) VALUES (?, ?, 0, 0, ?)",
    [name.trim(), hash, randomColor],
    function (err) {
      if (err) return res.status(400).json({ error: "That name is already registered. Please log in." });
      res.json({
        id: this.lastID,
        name: name.trim(),
        streak: 0,
        points: 0,
        color: randomColor
      });
    }
  );
});

// LOGIN (Name + Password ONLY)
app.post("/api/login", (req, res) => {
  const { name, password } = req.body;
  if (!name || !password) {
    return res.status(400).json({ error: "Please enter both Name and Password." });
  }

  db.get("SELECT * FROM users WHERE LOWER(name) = LOWER(?)", [name.trim()], async (err, user) => {
    if (!user) return res.status(401).json({ error: "No account found with that name." });
    const match = await bcrypt.compare(password, user.password);
    if (!match) return res.status(401).json({ error: "Incorrect password." });
    const { password: _, ...safeUser } = user;
    res.json(safeUser);
  });
});

// GET FULL APP STATE
app.get("/api/state", (req, res) => {
  db.all("SELECT id, name, streak, points, color FROM users ORDER BY points DESC", [], (err, users) => {
    db.all("SELECT * FROM challenges ORDER BY id DESC", [], (err2, challenges) => {
      db.all(
        `SELECT f.*, u.name AS author_name, u.color AS author_color
         FROM feed f JOIN users u ON f.user_id = u.id
         ORDER BY f.id DESC`,
        [],
        (err3, feed) => {
          res.json({ users: users || [], challenges: challenges || [], feed: feed || [] });
        }
      );
    });
  });
});

// GET RAW SQL DATABASE TABLES (No roll column)
app.get("/api/database", (req, res) => {
  db.all("SELECT id, name, streak, points, color FROM users ORDER BY id ASC", [], (e1, users) => {
    db.all("SELECT * FROM challenges ORDER BY id ASC", [], (e2, challenges) => {
      db.all("SELECT * FROM feed ORDER BY id ASC", [], (e3, feed) => {
        res.json({ users: users || [], challenges: challenges || [], feed: feed || [] });
      });
    });
  });
});

// CREATE CHALLENGE
app.post("/api/challenges", (req, res) => {
  const { title, category, duration, user_id } = req.body;
  const code = (category.slice(0, 4) + Math.floor(10 + Math.random() * 89)).toUpperCase();
  db.run(
    "INSERT INTO challenges (title, category, duration, progress, code, created_by) VALUES (?, ?, ?, 0, ?, ?)",
    [title, category, duration, code, user_id],
    function (err) {
      if (err) return res.status(500).json({ error: err.message });
      res.json({ id: this.lastID, title, category, duration, progress: 0, code });
    }
  );
});

// DAILY CHECK-IN
app.post("/api/checkin", (req, res) => {
  const { user_id, challenge_id, note } = req.body;
  db.get("SELECT * FROM challenges WHERE id = ?", [challenge_id], (err, ch) => {
    if (!ch) return res.status(404).json({ error: "Challenge not found" });
    const newProgress = Math.min(ch.duration, ch.progress + 1);
    db.run("UPDATE challenges SET progress = ? WHERE id = ?", [newProgress, challenge_id]);
    db.run("UPDATE users SET streak = streak + 1, points = points + 20 WHERE id = ?", [user_id]);
    db.run(
      "INSERT INTO feed (user_id, challenge_title, note, cheers) VALUES (?, ?, ?, 0)",
      [user_id, ch.title, note || `Completed Day ${newProgress} check-in for "${ch.title}"!`],
      () => res.json({ success: true, newProgress })
    );
  });
});

// CHEER POST
app.post("/api/cheer/:id", (req, res) => {
  db.run("UPDATE feed SET cheers = cheers + 1 WHERE id = ?", [req.params.id], (err) => {
    if (err) return res.status(500).json({ error: err.message });
    res.json({ success: true });
  });
});

app.listen(PORT, () => {
  console.log(`HabitDuel running at http://localhost:${PORT}`);
});