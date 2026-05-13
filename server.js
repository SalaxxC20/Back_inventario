const path = require("path");
require("dotenv").config({ path: path.join(__dirname, ".env") });

const express = require("express");
const cors = require("cors");
const fs = require("fs");
const multer = require("multer");
const { Pool } = require("pg");
const { maybeNotifyLowStock, verifyGmailOnStartup, sendGmailAlert } = require("./emailGmail");
const { preguntarInventarioConGroq } = require("./groqService");
const app = express();

app.use(cors());
app.use(express.json());

const databaseUrl = process.env.DATABASE_URL?.trim();
const pool = new Pool(
  databaseUrl
    ? {
        connectionString: databaseUrl,
        ssl:
          process.env.DB_SSL === "false"
            ? false
            : { rejectUnauthorized: false },
      }
    : {
        user: process.env.DB_USER || "postgres",
        host: process.env.DB_HOST || "localhost",
        database: process.env.DB_NAME || "Inventario",
        password: process.env.DB_PASSWORD,
        port: Number(process.env.DB_PORT || 5434),
      }
);

const uploadsFolder = path.join(__dirname, "uploads");
if (!fs.existsSync(uploadsFolder)) {
  fs.mkdirSync(uploadsFolder, { recursive: true });
}

const maxImageBytes = 3 * 1024 * 1024;

const imageStorage = multer.diskStorage({
  destination: (_req, _file, done) => done(null, uploadsFolder),
  filename: (_req, file, done) => {
    const ext = path.extname(file.originalname) || ".jpg";
    const unique = `${Date.now()}-${Math.round(Math.random() * 1e9)}`;
    done(null, `${unique}${ext}`);
  },
});

const upload = multer({
  storage: imageStorage,
  limits: { fileSize: maxImageBytes },
  fileFilter: (_req, file, done) => {
    if (file.mimetype.startsWith("image/")) {
      done(null, true);
    } else {
      done(new Error("Solo se permiten archivos de imagen"));
    }
  },
});

const serverPublicUrl = process.env.SERVER_PUBLIC_URL || "http://localhost:3001";

function uploadSingle(req, res, next) {
  upload.single("imagen")(req, res, (err) => {
    if (err) {
      res.status(400).json({
        error: err.message || "Error al subir la imagen",
      });
      return;
    }
    next();
  });
}

app.use("/uploads", express.static(uploadsFolder));

/** Solo con ALLOW_TEST_EMAIL=1 en .env — envía un correo de prueba */
app.post("/api/probar-correo", async (req, res) => {
  if (process.env.ALLOW_TEST_EMAIL !== "1") {
    return res.status(404).json({ error: "No disponible" });
  }
  try {
    const ok = await sendGmailAlert({
      subject: "[Inventario] Prueba de correo",
      html: "<p>Si ves este mensaje, Gmail SMTP está bien configurado.</p>",
    });
    res.json({ ok, mensaje: ok ? "Revisa tu bandeja (y spam)." : "Falló — mira la consola del servidor." });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.get("/api/productos", async (req, res) => {
  try {
    const result = await pool.query("SELECT * FROM inventario.productos");
    res.json(result.rows);
  } catch (error) {
    console.error("Error al obtener los productos", error);
    res.status(500).json({ error: "Error al obtener los productos" });
  }
});

app.post("/api/ia/preguntar", async (req, res) => {
  try {
    const pregunta = String(req.body?.pregunta || "").trim();
    if (!pregunta) {
      return res.status(400).json({ error: "La pregunta es obligatoria" });
    }

    const result = await pool.query(
      "SELECT id, nombre, precio, img, stock FROM inventario.productos ORDER BY id ASC"
    );
    const respuesta = await preguntarInventarioConGroq({
      pregunta,
      productos: result.rows,
    });

    res.json({ respuesta });
  } catch (error) {
    console.error("Error al preguntar a la IA", error);
    res.status(500).json({ error: error.message || "Error al preguntar a la IA" });
  }
});

app.post("/api/productos/agregar", uploadSingle, async (req, res) => {
  try {
    const { nombre, precio, stock } = req.body;
    let img = "";
    if (req.file) {
      img = `${serverPublicUrl}/uploads/${req.file.filename}`;
    }
    const result = await pool.query(
      "INSERT INTO inventario.productos (nombre, precio, img, stock) VALUES ($1, $2, $3, $4) RETURNING *",
      [nombre, precio, img, stock]
    );
    const row = result.rows[0];
    void maybeNotifyLowStock(row).catch((e) =>
      console.error("[email]", e.message)
    );
    res.json(row);
  } catch (error) {
    console.error("Error al agregar el producto", error);
    res.status(500).json({ error: "Error al agregar el producto" });
  }
});

app.delete("/api/productos/eliminar/:id", async (req, res) => {
  try {
    const { id } = req.params;
    const result = await pool.query(
      "DELETE FROM inventario.productos WHERE id = $1 RETURNING *",
      [id]
    );
    if (result.rows.length === 0) {
      return res.status(404).json({ error: "Producto no encontrado" });
    }
    res.json(result.rows[0]);
  } catch (error) {
    console.error("Error al eliminar el producto", error);
    res.status(500).json({ error: "Error al eliminar el producto" });
  }
});

app.put("/api/productos/actualizar/:id", uploadSingle, async (req, res) => {
  try {
    const { id } = req.params;
    const { nombre, precio, stock } = req.body;

    const prev = await pool.query(
      "SELECT img FROM inventario.productos WHERE id = $1",
      [id]
    );
    if (prev.rows.length === 0) {
      if (req.file) {
        const orphan = path.join(uploadsFolder, req.file.filename);
        fs.unlink(orphan, () => {});
      }
      return res.status(404).json({ error: "Producto no encontrado" });
    }

    let img = prev.rows[0].img || "";
    if (req.file) {
      img = `${serverPublicUrl}/uploads/${req.file.filename}`;
    }

    const result = await pool.query(
      "UPDATE inventario.productos SET nombre = $1, precio = $2, stock = $3, img = $4 WHERE id = $5 RETURNING *",
      [nombre, precio, stock, img, id]
    );
    if (result.rows.length === 0) {
      return res.status(404).json({ error: "Producto no encontrado" });
    }
    const updated = result.rows[0];
    void maybeNotifyLowStock(updated).catch((e) =>
      console.error("[email]", e.message)
    );
    res.json(updated);
  } catch (error) {
    console.error("Error al actualizar el producto", error);
    res.status(500).json({ error: "Error al actualizar el producto" });
  }
});

app.listen(3001, () => {
  console.log("Servidor corriendo en puerto 3001");
  void verifyGmailOnStartup();
});