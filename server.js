require("dotenv").config();
const express = require("express");
const session = require("express-session");
const PgSession = require("connect-pg-simple")(session);
const { Pool } = require("pg");
const bcrypt = require("bcryptjs");
const multer = require("multer");
const helmet = require("helmet");
const path = require("path");
const fs = require("fs");
const crypto = require("crypto");

const app = express();
const PORT = process.env.PORT || 3000;
const isProd = process.env.NODE_ENV === "production";
const uploadDir = path.join(__dirname, "uploads");
fs.mkdirSync(uploadDir, { recursive: true });

if (!process.env.DATABASE_URL) {
  console.error("DATABASE_URL is missing. Add it in your hosting Environment Variables.");
  process.exit(1);
}
if (!process.env.SESSION_SECRET || process.env.SESSION_SECRET.length < 32) {
  console.error("SESSION_SECRET must be at least 32 characters.");
  process.exit(1);
}
if (!process.env.ADMIN_USERNAME || !process.env.ADMIN_PASSWORD ||
    process.env.ADMIN_PASSWORD === "replace-with-a-strong-unique-password") {
  console.error("Set ADMIN_USERNAME and a strong ADMIN_PASSWORD before starting.");
  process.exit(1);
}

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.PGSSL === "true" ? { rejectUnauthorized: false } : undefined
});

app.set("trust proxy", 1);
app.use(helmet({ contentSecurityPolicy: false }));
app.use(express.json({ limit: "1mb" }));
app.use(express.urlencoded({ extended: true, limit: "1mb" }));
app.use(session({
  store: new PgSession({ pool, tableName: "user_sessions", createTableIfMissing: true }),
  secret: process.env.SESSION_SECRET,
  resave: false,
  saveUninitialized: false,
  cookie: { httpOnly: true, sameSite: "lax", secure: isProd, maxAge: 8 * 60 * 60 * 1000 }
}));

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, uploadDir),
  filename: (_req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    cb(null, `${Date.now()}-${crypto.randomBytes(8).toString("hex")}${ext}`);
  }
});
const allowedMimes = new Set(["image/jpeg", "image/png", "image/webp"]);
const upload = multer({
  storage,
  limits: { fileSize: 5 * 1024 * 1024, files: 1 },
  fileFilter: (_req, file, cb) => {
    if (!allowedMimes.has(file.mimetype)) return cb(new Error("Only JPG, PNG or WEBP images are allowed."));
    cb(null, true);
  }
});

async function initDb() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS products (
      id SERIAL PRIMARY KEY, name TEXT NOT NULL, description TEXT DEFAULT '',
      price INTEGER NOT NULL CHECK(price >= 0), category TEXT DEFAULT 'Stationery',
      image_url TEXT DEFAULT '', active BOOLEAN DEFAULT TRUE,
      created_at TIMESTAMPTZ DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS orders (
      id BIGSERIAL PRIMARY KEY, customer_name TEXT NOT NULL, phone TEXT NOT NULL,
      address TEXT NOT NULL, items JSONB NOT NULL, subtotal INTEGER NOT NULL,
      utr TEXT NOT NULL, payment_image TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','verified','rejected')),
      created_at TIMESTAMPTZ DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  `);
  const count = await pool.query("SELECT COUNT(*)::int AS n FROM products");
  if (count.rows[0].n === 0) {
    const seeds = [
      ["Premium Notebook Set", "Elegant ruled notebooks for everyday notes.", 1299, "Notebooks", ""],
      ["Pastel Pen Collection", "Smooth-writing pens in a soft pastel palette.", 899, "Pens", ""],
      ["Desk Organizer", "Minimal organizer for a tidy workspace.", 1799, "Desk Accessories", ""],
      ["Planner & Journal Bundle", "Plan your days with a premium planner bundle.", 2199, "Planners", ""],
      ["Artist Sketchbook", "Quality paper for sketches and ideas.", 1499, "Art Supplies", ""],
      ["Sticky Notes Set", "A useful set of colourful page markers.", 499, "Paper Goods", ""]
    ];
    for (const p of seeds) await pool.query(
      "INSERT INTO products(name,description,price,category,image_url) VALUES($1,$2,$3,$4,$5)", p
    );
  }
  await pool.query("INSERT INTO settings(key,value) VALUES('upi_id',''),('qr_image','') ON CONFLICT(key) DO NOTHING");
}

function adminOnly(req, res, next) {
  if (!req.session.isAdmin) return res.status(401).json({ error: "Please log in as admin." });
  next();
}
function safeError(err, res) {
  console.error(err);
  res.status(400).json({ error: err.message || "Something went wrong." });
}

app.get("/api/products", async (_req, res) => {
  try {
    const { rows } = await pool.query("SELECT id,name,description,price,category,image_url FROM products WHERE active=true ORDER BY id");
    res.json(rows);
  } catch (e) { safeError(e, res); }
});

app.get("/api/store-settings", async (_req, res) => {
  try {
    const { rows } = await pool.query("SELECT key,value FROM settings WHERE key IN ('upi_id','qr_image')");
    const result = Object.fromEntries(rows.map(r => [r.key, r.value]));
    res.json({ upi_id: result.upi_id || "", qr_image: result.qr_image || "" });
  } catch (e) { safeError(e, res); }
});

app.post("/api/orders", upload.single("paymentScreenshot"), async (req, res) => {
  try {
    const { customerName, phone, address, items, utr } = req.body;
    if (!customerName?.trim() || !phone?.trim() || !address?.trim() || !utr?.trim() || !req.file) {
      return res.status(400).json({ error: "Please complete all details and upload the payment screenshot." });
    }
    let cart;
    try { cart = JSON.parse(items || "[]"); } catch { return res.status(400).json({ error: "Invalid cart data." }); }
    if (!Array.isArray(cart) || cart.length === 0) return res.status(400).json({ error: "Your cart is empty." });

    const ids = cart.map(x => Number(x.id)).filter(Number.isInteger);
    const { rows: products } = await pool.query(
      "SELECT id,name,price FROM products WHERE active=true AND id = ANY($1::int[])", [ids]
    );
    const productMap = new Map(products.map(p => [p.id, p]));
    const cleanItems = [];
    let subtotal = 0;
    for (const line of cart) {
      const product = productMap.get(Number(line.id));
      const qty = Math.max(1, Math.min(100, Number.parseInt(line.quantity, 10) || 1));
      if (!product) return res.status(400).json({ error: "A product in your cart is unavailable." });
      subtotal += product.price * qty;
      cleanItems.push({ id: product.id, name: product.name, price: product.price, quantity: qty });
    }
    if (subtotal < 7999) return res.status(400).json({ error: "Minimum order value is ₹7,999." });

    const imagePath = `/uploads/${req.file.filename}`;
    const result = await pool.query(
      `INSERT INTO orders(customer_name,phone,address,items,subtotal,utr,payment_image)
       VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
      [customerName.trim(), phone.trim(), address.trim(), JSON.stringify(cleanItems), subtotal, utr.trim(), imagePath]
    );
    res.status(201).json({ message: "Order submitted. Payment will be checked manually.", orderId: result.rows[0].id });
  } catch (e) { safeError(e, res); }
});

app.post("/api/admin/login", async (req, res) => {
  const { username, password } = req.body || {};
  const validUser = username === process.env.ADMIN_USERNAME;
  const validPass = typeof password === "string" && password.length <= 200 &&
    await bcrypt.compare(password, await bcrypt.hash(process.env.ADMIN_PASSWORD, 10));
  // Compare against configured password without storing it in the database.
  if (!validUser || !validPass) return res.status(401).json({ error: "Incorrect username or password." });
  req.session.isAdmin = true;
  res.json({ message: "Logged in." });
});
app.post("/api/admin/logout", adminOnly, (req, res) => req.session.destroy(() => res.json({ message: "Logged out." })));
app.get("/api/admin/me", (req, res) => res.json({ loggedIn: !!req.session.isAdmin }));

app.get("/api/admin/orders", adminOnly, async (_req, res) => {
  try {
    const { rows } = await pool.query("SELECT * FROM orders ORDER BY created_at DESC");
    res.json(rows);
  } catch (e) { safeError(e, res); }
});
app.patch("/api/admin/orders/:id", adminOnly, async (req, res) => {
  const { status } = req.body || {};
  if (!["verified", "rejected"].includes(status)) return res.status(400).json({ error: "Invalid status." });
  try {
    const result = await pool.query("UPDATE orders SET status=$1 WHERE id=$2 RETURNING id,status", [status, req.params.id]);
    if (!result.rowCount) return res.status(404).json({ error: "Order not found." });
    res.json(result.rows[0]);
  } catch (e) { safeError(e, res); }
});
app.post("/api/admin/settings", adminOnly, upload.single("qrImage"), async (req, res) => {
  try {
    const upiId = String(req.body.upiId || "").trim().slice(0, 120);
    await pool.query("INSERT INTO settings(key,value) VALUES('upi_id',$1) ON CONFLICT(key) DO UPDATE SET value=$1", [upiId]);
    if (req.file) {
      const qrPath = `/uploads/${req.file.filename}`;
      await pool.query("INSERT INTO settings(key,value) VALUES('qr_image',$1) ON CONFLICT(key) DO UPDATE SET value=$1", [qrPath]);
    }
    res.json({ message: "Payment settings saved." });
  } catch (e) { safeError(e, res); }
});
app.post("/api/admin/products", adminOnly, async (req, res) => {
  try {
    const { name, description = "", price, category = "Stationery", image_url = "" } = req.body || {};
    const n = String(name || "").trim();
    const p = Number(price);
    if (!n || !Number.isInteger(p) || p < 0) return res.status(400).json({ error: "Enter a product name and valid whole-number price." });
    const { rows } = await pool.query(
      "INSERT INTO products(name,description,price,category,image_url) VALUES($1,$2,$3,$4,$5) RETURNING *",
      [n, String(description), p, String(category), String(image_url)]
    );
    res.status(201).json(rows[0]);
  } catch (e) { safeError(e, res); }
});
app.patch("/api/admin/products/:id/toggle", adminOnly, async (req, res) => {
  try {
    const { rows } = await pool.query("UPDATE products SET active=NOT active WHERE id=$1 RETURNING id,active", [req.params.id]);
    if (!rows.length) return res.status(404).json({ error: "Product not found." });
    res.json(rows[0]);
  } catch (e) { safeError(e, res); }
});

app.use("/uploads", express.static(uploadDir, { fallthrough: false, maxAge: "1d" }));
app.use(express.static(path.join(__dirname, "public")));
app.get("*", (_req, res) => res.sendFile(path.join(__dirname, "public", "index.html")));
app.use((err, _req, res, _next) => {
  console.error(err);
  res.status(400).json({ error: err.message || "Upload or request failed." });
});

initDb().then(() => {
  app.listen(PORT, () => console.log(`PaperNest running on port ${PORT}`));
}).catch(err => {
  console.error("Database initialization failed:", err);
  process.exit(1);
});
