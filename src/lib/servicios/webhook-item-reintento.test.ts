import { describe, expect, it } from "vitest";
import { falloDeLectura, procesarItem } from "./webhooks";
import { nuevoDiagnostico } from "../meli/sync";

// Publicación de Full: el SKU no viene en el item, vive en el user product.
const itemFull = {
  id: "MLM6685870478",
  title: "Tenis GT384 Negro 25",
  status: "paused",
  user_product_id: "MLMU1",
  inventory_id: "ABCD12345",
  shipping: { logistic_type: "fulfillment" },
  attributes: [],
};

function clienteFalso(opciones: { userProduct: "429" | "ok"; lote?: number }) {
  return {
    get: async (ruta: string) => {
      if (ruta === "/items") return [{ code: opciones.lote ?? 200, body: itemFull }];
      if (ruta.startsWith("/user-products/")) {
        if (opciones.userProduct === "429") throw new Error("MELI 429 Too Many Requests");
        return { id: "MLMU1", attributes: [{ id: "SELLER_SKU", values: [{ name: "GT384-BLACK-25-MX" }] }] };
      }
      throw new Error(`ruta inesperada ${ruta}`);
    },
  } as any;
}

// Una base que falla si alguien intenta escribir: con lectura a medias no se toca nada.
const dbQueNoSeToca = new Proxy({}, { get: () => () => { throw new Error("no debía escribir"); } }) as any;

describe("aviso de MELI de una publicación que no se pudo leer", () => {
  it("si el user product da 429, lanza para que el aviso se reintente (no se marca procesado)", async () => {
    await expect(
      procesarItem(dbQueNoSeToca, "cuenta", clienteFalso({ userProduct: "429" }), "/items/MLM6685870478"),
    ).rejects.toThrow(/se reintenta/);
  });

  it("si MELI rechaza la publicación dentro del lote con 429, también se reintenta", async () => {
    await expect(
      procesarItem(dbQueNoSeToca, "cuenta", clienteFalso({ userProduct: "ok", lote: 429 }), "/items/MLM6685870478"),
    ).rejects.toThrow(/se reintenta/);
  });

  it("una lectura completa no cuenta como falla", () => {
    expect(falloDeLectura(nuevoDiagnostico())).toBeNull();
  });
});
