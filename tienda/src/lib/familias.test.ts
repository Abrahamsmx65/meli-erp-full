import { describe, expect, it } from "vitest";
import {
  descripcionSinRepetir,
  familiaDe,
  filtrarProductos,
  fotosDeTarjeta,
  garantiaDe,
  nombreCategoria,
  tallasDisponibles,
  tiposDe,
} from "./familias";
import type { ProductoVista } from "./tienda";

function producto(id: string, categoria: string, tallas: Record<string, number>, precio = 300): ProductoVista {
  const ts = Object.entries(tallas).map(([talla, disponible]) => ({ skuId: `${id}-${talla}`, talla, precio, precioLista: null, disponible }));
  const disponible = ts.reduce((s, t) => s + t.disponible, 0);
  return {
    product_id: id,
    modelo: id,
    titulo: id,
    descripcion: null,
    imagenes: [`${id}-a.jpg`],
    categoria,
    colores: [{ color: "Negro", imagen: null, fotos: [`${id}-1.jpg`, `${id}-2.jpg`], tallas: ts, disponible }],
    precioDesde: precio,
    precioListaDesde: null,
    disponible,
    tallasRango: null,
  };
}

describe("familias", () => {
  it("cada categoría del ERP cae en su familia", () => {
    expect(familiaDe("UGG PANTUFLAS")?.slug).toBe("pantuflas");
    expect(familiaDe("Botas mujer")?.slug).toBe("botas");
    expect(familiaDe("UGG BOTAS")?.slug).toBe("botas");
    expect(familiaDe("CORCHO FRIO")?.slug).toBe("sandalias");
    expect(familiaDe("EVA")?.slug).toBe("sandalias");
    expect(familiaDe("MUJER MODA")?.slug).toBe("sandalias");
    expect(familiaDe("Fundas")).toBeNull();
    expect(familiaDe(null)).toBeNull();
  });

  it("el cliente ve un nombre, no el código del ERP", () => {
    expect(nombreCategoria("UGG PANTUFLAS")).toBe("Pantuflas de borrego");
    expect(nombreCategoria("corcho  frío")).toBe("Corcho con borrego");
    expect(nombreCategoria("TENIS")).toBe("Tenis");
    expect(nombreCategoria("")).toBeNull();
  });

  it("filtra por familia, tipo y talla; lo agotado va al final", () => {
    const lista = [
      producto("a", "EVA", { "24": 0 }),
      producto("b", "CORCHO", { "24": 5, "25": 1 }),
      producto("c", "EVA", { "25": 9 }),
      producto("d", "UGG BOTAS", { "24": 20 }),
    ];
    expect(filtrarProductos(lista, { familia: "sandalias" }).map((p) => p.product_id)).toEqual(["c", "b", "a"]);
    expect(filtrarProductos(lista, { familia: "sandalias", tipo: "EVA" }).map((p) => p.product_id)).toEqual(["c", "a"]);
    expect(filtrarProductos(lista, { talla: "24" }).map((p) => p.product_id)).toEqual(["d", "b"]);
    expect(filtrarProductos(lista, { familia: "sandalias", orden: "precio-menor" }).at(-1)?.product_id).toBe("a");
  });

  it("tallas y tipos con existencia, en orden", () => {
    const lista = [producto("a", "EVA", { "26": 1, "23": 0 }), producto("b", "CORCHO", { "24": 2 })];
    expect(tallasDisponibles(lista)).toEqual(["24", "26"]);
    expect(tiposDe(lista)).toEqual(["De corcho", "EVA"]);
  });

  it("la tarjeta usa la foto del color con existencia y la segunda para el cambio", () => {
    expect(fotosDeTarjeta(producto("a", "EVA", { "24": 1 }))).toEqual({ principal: "a-1.jpg", segunda: "a-2.jpg" });
  });

  it("no repite en la descripción lo que dicen los puntos clave y lee la garantía", () => {
    const d = "Suela de EVA.\nMuy ligera\nGarantía del vendedor: 30 días";
    expect(descripcionSinRepetir(d, ["Suela de EVA"])).toEqual(["Muy ligera"]);
    expect(garantiaDe(d)).toBe("30 días");
    expect(garantiaDe(null)).toBeNull();
  });
});
