import { imagenCarta } from './imagenes-carta';

describe('imágenes iniciales de la carta', () => {
  it('corrige las imágenes genéricas antiguas de cada categoría', () => {
    expect(imagenCarta('Chanka de Pollo', '/public/platos/caldocola.webp')).toBe('/public/platos/chankapollo.webp');
    expect(imagenCarta('Riñón al Perol', '/public/platos/caldocola.webp')).toBe('/public/platos/rinonperol.webp');
    expect(imagenCarta('Fanta', '/public/platos/cocacola.webp')).toBe('/public/platos/fanta.webp');
    expect(imagenCarta('Cascada', '/public/platos/cocacola.webp')).toBe('/public/platos/cascada.webp');
    expect(imagenCarta('Acuarius', '/public/platos/delvalle.webp')).toBe('/public/platos/acuarius.webp');
    expect(imagenCarta('Paceña', '/public/platos/huari.webp')).toBe('/public/platos/pacena.webp');
  });

  it('conserva fotos personalizadas, nombres distintos y las imágenes correctas', () => {
    expect(imagenCarta('Fanta', '/public/uploads/mi-foto.webp')).toBe('/public/uploads/mi-foto.webp');
    expect(imagenCarta('Fanta', '/public/platos/fanta.webp')).toBe('/public/platos/fanta.webp');
    expect(imagenCarta('Mi producto', '/public/platos/cocacola.webp')).toBe('/public/platos/cocacola.webp');
    expect(imagenCarta('Fanta', null)).toBeNull();
  });
});
