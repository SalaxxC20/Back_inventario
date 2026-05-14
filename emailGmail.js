/* Contraseña de aplicación: https://myaccount.google.com/apppasswords */

const nodemailer = require("nodemailer");

const STOCK_ALERT_MIN = Number(process.env.STOCK_ALERT_MIN ?? 5);
const EMAIL_DEBUG = process.env.EMAIL_DEBUG === "1" || process.env.EMAIL_DEBUG === "true";

function escapeHtml(s) {
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function getTransporter() {
  const user = process.env.GMAIL_USER?.trim();
  const pass = process.env.GMAIL_APP_PASSWORD?.replace(/\s/g, "");

  if (!user || !pass) {
    return null;
  }

  return nodemailer.createTransport({
    host: "smtp.gmail.com",
    port: 587,
    secure: false,
    auth: { user, pass },
  });
}

async function verifyGmailOnStartup() {
  const t = getTransporter();
  if (!t) {
    console.warn(
      "[email] No hay correo: crea server/.env con GMAIL_USER y GMAIL_APP_PASSWORD"
    );
    return;
  }
  const masked = process.env.GMAIL_USER.trim().replace(
    /^(.{2}).+(@.+)$/,
    "$1***$2"
  );
  console.log("[email] Probando Gmail SMTP para:", masked);
  try {
    await t.verify();
    console.log("[email] Gmail respondió bien (listo para enviar).");
  } catch (e) {
    console.error("[email] Falló la prueba con Gmail:", e.message);
    console.error(
      "[email] Revisa: 1) 2 pasos activos  2) contraseña de APLICACIÓN (16 caracteres)  3) .env en carpeta server/  4) sin VPN que bloquee SMTP"
    );
  }
}

async function sendGmailAlert({ subject, html }) {
  const transporter = getTransporter();
  if (!transporter) {
    console.warn(
      "[email] Falta GMAIL_USER o GMAIL_APP_PASSWORD en server/.env"
    );
    return false;
  }
  const from = process.env.GMAIL_USER.trim();
  const to = process.env.GMAIL_USER.trim();
  try {
    await transporter.sendMail({
      from,
      to,
      subject,
      html,
      text: subject,
    });
    return true;
  } catch (err) {
    console.error("[email] Error al enviar:", err.message);
    if (err.response) console.error("[email] Respuesta SMTP:", err.response);
    if (err.code) console.error("[email] Código:", err.code);
    return false;
  }
}

async function maybeNotifyLowStock(row) {
  if (!row || row.id == null) return;

  const stock = Number(row.stock);

  if (!Number.isFinite(stock)) {
    if (EMAIL_DEBUG)
      console.log("[email] Sin aviso: stock no es número", row.stock);
    return;
  }
  
  if (stock >= STOCK_ALERT_MIN) {
    if (EMAIL_DEBUG)
      console.log(
        `[email] Sin aviso: stock ${stock} no es bajo (umbral < ${STOCK_ALERT_MIN})`
      );
    return;
  }

  const id = row.id;
  const nombre = row.nombre ?? "—";
  const subject = `[Inventario] Bajo stock: ${nombre}`;
  const html = `<p>El producto <strong>${escapeHtml(
    nombre
  )}</strong> está por debajo del umbral.</p>
<ul>
  <li><strong>Stock actual:</strong> ${stock}</li>
  <li><strong>Umbral alerta:</strong> menor que ${STOCK_ALERT_MIN}</li>
  <li><strong>ID producto:</strong> ${escapeHtml(String(id))}</li>
</ul>`;

  const ok = await sendGmailAlert({ subject, html });
  if (ok) console.log("[email] Alerta enviada · producto", id);
}

module.exports = {
  maybeNotifyLowStock,
  sendGmailAlert,
  verifyGmailOnStartup,
};
