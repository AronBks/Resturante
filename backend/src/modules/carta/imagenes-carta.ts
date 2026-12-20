/** Corrige únicamente las asociaciones genéricas de los datos iniciales antiguos. */
const imagenesIniciales: Record<string, { anterior: string; correcta: string }> = {
  'kawi': { anterior: 'caldocola', correcta: 'kawi' },
  'rinon': { anterior: 'caldocola', correcta: 'rinon' },
  'rinon al perol': { anterior: 'caldocola', correcta: 'rinonperol' },
  'chanka de pollo': { anterior: 'caldocola', correcta: 'chankapollo' },
  'pulpito': { anterior: 'caldocola', correcta: 'pulpitos' },
  'mixto': { anterior: 'caldocola', correcta: 'mixto' },
  'fanta': { anterior: 'cocacola', correcta: 'fanta' },
  'sprite': { anterior: 'cocacola', correcta: 'sprite' },
  'simba': { anterior: 'cocacola', correcta: 'simba' },
  'cascada': { anterior: 'cocacola', correcta: 'cascada' },
  'acuarius': { anterior: 'delvalle', correcta: 'acuarius' },
  'pura vida': { anterior: 'delvalle', correcta: 'puravida' },
  'pacena': { anterior: 'huari', correcta: 'pacena' },
};

export function imagenCarta(nombre: string, imagen: string | null): string | null {
  const clave = nombre.trim().toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\s+/g, ' ');
  const asociacion = imagenesIniciales[clave];
  if (asociacion && imagen === `/public/platos/${asociacion.anterior}.webp`) {
    return `/public/platos/${asociacion.correcta}.webp`;
  }
  return imagen;
}
