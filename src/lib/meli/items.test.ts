import { afterEach, describe, expect, it, vi } from "vitest";
import { MeliClient, reiniciarMultiget, traerItemsMeli } from "./client";

function cliente(): MeliClient {
  return new MeliClient({
    clientId: "x",
    clientSecret: "y",
    credenciales: { accessToken: "t", refreshToken: "r", expiraEn: Date.now() + 3_600_000 },
  });
}

function respuesta(status: number, cuerpo: unknown): Response {
  return new Response(JSON.stringify(cuerpo), { status, headers: { "content-type": "application/json" } });
}

afterEach(() => {
  vi.unstubAllGlobals();
  reiniciarMultiget();
});

describe("traerItemsMeli", () => {
  it("usa el multiget mientras MELI lo dé, de 20 en 20", async () => {
    const llamadas: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => {
      llamadas.push(url);
      const ids = new URL(url).searchParams.get("ids")!.split(",");
      return respuesta(200, ids.map((id) => ({ code: 200, body: { id } })));
    });
    const ids = Array.from({ length: 25 }, (_, i) => `MLM${i}`);
    const r = await traerItemsMeli<{ id: string }>(cliente(), ids, "id,pictures");
    expect(r.map((e) => e.body.id)).toEqual(ids);
    expect(llamadas).toHaveLength(2);
    expect(llamadas[0]).toContain("/items?ids=MLM0%2C");
    expect(llamadas[0]).toContain("attributes=id%2Cpictures");
  });

  it("al 403 ResourceDeprecated se pasa a /items/{id} y ya no vuelve a probar el multiget", async () => {
    const llamadas: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => {
      llamadas.push(url);
      const u = new URL(url);
      if (u.pathname === "/items") {
        return respuesta(403, {
          message: "Resource deprecated - client no longer allowed to consume this resource",
          error: "ResourceDeprecated",
          status: 403,
        });
      }
      const id = u.pathname.split("/").pop()!;
      if (id === "MLM404") return respuesta(404, { message: "Item not found", error: "not_found", status: 404 });
      return respuesta(200, { id, pictures: [{ id: "1-MLM1" }] });
    });
    const c = cliente();
    const r = await traerItemsMeli<{ id: string }>(c, ["MLM1", "MLM404", "MLM2"], "id,pictures");
    expect(r.map((e) => [e.code, e.body?.id ?? null])).toEqual([
      [200, "MLM1"],
      [404, null],
      [200, "MLM2"],
    ]);
    expect(llamadas[0]).toContain("/items?ids=");
    expect(llamadas.slice(1).every((u) => /\/items\/MLM\d+\?attributes=id%2Cpictures$/.test(u))).toBe(true);

    // La siguiente llamada ya no toca el multiget.
    llamadas.length = 0;
    await traerItemsMeli<{ id: string }>(c, ["MLM3"]);
    expect(llamadas).toEqual(["https://api.mercadolibre.com/items/MLM3"]);
  });

  it("un 403 que no es deprecación se propaga", async () => {
    vi.stubGlobal("fetch", async () => respuesta(403, { message: "forbidden", error: "forbidden", status: 403 }));
    await expect(traerItemsMeli(cliente(), ["MLM1"])).rejects.toThrow(/MELI 403/);
  });
});
