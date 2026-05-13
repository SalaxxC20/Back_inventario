const GROQ_API_URL = process.env.GROQ_API_URL || "https://api.groq.com/openai/v1";
const GROQ_MODEL = process.env.GROQ_MODEL || "llama-3.1-8b-instant";

function prepararContextoProductos(productos) {
  if (!Array.isArray(productos) || productos.length === 0) {
    return "No hay productos registrados.";
  }

  return productos
    .map((producto) => {
      const precio = Number(producto.precio);
      const stock = Number(producto.stock);

      return [
        `ID: ${producto.id}`,
        `Nombre: ${producto.nombre}`,
        `Precio: ${Number.isFinite(precio) ? precio : producto.precio}`,
        `Stock: ${Number.isFinite(stock) ? stock : producto.stock}`,
        `Tiene imagen: ${producto.img ? "sí" : "no"}`,
      ].join(" | ");
    })
    .join("\n");
}

async function preguntarInventarioConGroq({ pregunta, productos }) {
  const apiKey = process.env.GROQ_API_KEY?.trim();
  if (!apiKey) {
    throw new Error("Falta GROQ_API_KEY en server/.env");
  }

  const contexto = prepararContextoProductos(productos);

  let response;
  try {
    response = await fetch(`${GROQ_API_URL}/chat/completions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model: GROQ_MODEL,
        messages: [
          {
            role: "system",
            content:
              "Eres un asistente para un sistema de inventario. Responde en español, claro y breve. Usa solo los datos de productos entregados; si no hay datos suficientes, dilo.",
          },
          {
            role: "user",
            content: `Productos actuales:\n${contexto}\n\nPregunta del usuario:\n${pregunta}`,
          },
        ],
        temperature: 0.2,
      }),
    });
  } catch {
    throw new Error("No se pudo conectar con Groq");
  }

  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(
      data.error?.message || data.error || "Groq no pudo responder la pregunta"
    );
  }

  return (
    data.choices?.[0]?.message?.content?.trim() ||
    "Groq no devolvió una respuesta."
  );
}

module.exports = { preguntarInventarioConGroq };
