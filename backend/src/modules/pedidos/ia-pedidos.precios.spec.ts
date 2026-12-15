import { IaPedidosService, PlatoDisponible } from './ia-pedidos.service';

describe('Tukuy IA: precios y respaldo local', () => {
  const platos: PlatoDisponible[] = [
    { id: 'kawi', nombre: 'Kawi', precioVenta: 22, categoriaId: 1, enHorario: true },
    { id: 'fanta', nombre: 'Fanta', precioVenta: 20, categoriaId: 1, enHorario: true },
    { id: 'pique', nombre: 'Pique', precioVenta: 80, categoriaId: 1, enHorario: true,
      variantes: [{ id: 'medio', nombre: 'Medio', precio: 80 }, { id: 'entero', nombre: 'Entero', precio: 120 }] },
  ];
  const service = new IaPedidosService({ get: () => '' } as any, {} as any);
  const local = (texto: string, previa: any[] = []) => (service as any).interpretarConMotorLocal(texto, previa, platos);

  it('informa cantidad, precio unitario, subtotal y total del pedido', () => {
    const resultado = local('quiero 2 kawis');
    expect(resultado.comandaActualizada[0].cantidad).toBe(2);
    expect(resultado.respuestaMesero).toContain('Bs. 22.00 c/u');
    expect(resultado.respuestaMesero).toContain('Bs. 44.00');
  });

  it('responde la consulta de precios sin añadir productos ni modificar la comanda', () => {
    const previa = local('quiero 2 kawis').comandaActualizada;
    const resultado = local('cuanto cuesta fanta', previa);
    expect(resultado.respuestaMesero).toContain('Bs. 20.00 por unidad');
    expect(resultado.comandaActualizada).toHaveLength(1);
    expect(resultado.comandaActualizada[0].cantidad).toBe(2);
  });

  it('muestra los precios de las porciones sin escoger una por el cliente', () => {
    const resultado = local('precio del pique');
    expect(resultado.respuestaMesero).toContain('Medio: Bs. 80.00');
    expect(resultado.respuestaMesero).toContain('Entero: Bs. 120.00');
    expect(resultado.comandaActualizada).toHaveLength(0);
  });

  it('solicita la presentación antes de añadir un producto con variantes', () => {
    const resultado = local('quiero un pique');
    expect(resultado.respuestaMesero).toContain('¿Qué tamaño prefiere de Pique?');
    expect(resultado.comandaActualizada).toHaveLength(0);
  });

  it('acepta una presentación elegida en el siguiente mensaje', () => {
    const resultado = (service as any).interpretarConMotorLocal('entero', [], platos, [
      { rol: 'usuario', texto: 'quiero un pique' },
      { rol: 'asistente', texto: '¿Qué tamaño prefiere de Pique? Medio: Bs. 80.00; Entero: Bs. 120.00.' },
    ]);
    expect(resultado.comandaActualizada).toHaveLength(1);
    expect(resultado.comandaActualizada[0]).toEqual(expect.objectContaining({ varianteId: 'entero', precioUnitario: 120, cantidad: 1 }));
  });

  it('no confunde los litros de la presentación con la cantidad de botellas', () => {
    const fanta: PlatoDisponible = { id: 'f', nombre: 'Fanta', precioVenta: 20, categoriaId: 1, enHorario: true,
      variantes: [{ id: '25', nombre: '2,5 litros', precio: 20 }, { id: '3', nombre: '3 litros', precio: 25 }] };
    const resultado = (service as any).interpretarConMotorLocal('quiero 3 litros de fanta', [], [fanta]);
    expect(resultado.comandaActualizada[0]).toEqual(expect.objectContaining({ varianteId: '3', cantidad: 1, precioUnitario: 25 }));
  });

  it('informa tamaño y precio de una cerveza al consultar sin añadirla', () => {
    const huari: PlatoDisponible = { id: 'h', nombre: 'Huari', descripcion: 'Cerveza Huari, botella de 620 ml.', precioVenta: 25, categoriaId: 1, enHorario: true };
    const inca: PlatoDisponible = { id: 'i', nombre: 'Bi-cervecina El Inca', descripcion: 'Botella de 1 litro.', precioVenta: 20, categoriaId: 1, enHorario: true };
    const resultado = (service as any).interpretarConMotorLocal('que tamaño y precio tiene la cerveza huari', [], [huari, inca]);
    expect(resultado.respuestaMesero).toContain('620 ml: Bs. 25.00');
    expect(resultado.respuestaMesero).not.toContain('Inca');
    expect(resultado.comandaActualizada).toHaveLength(0);
  });

  it('permite pedir dos presentaciones distintas sin sustituir la primera', () => {
    const fanta: PlatoDisponible = { id: 'f', nombre: 'Fanta', precioVenta: 20, categoriaId: 1, enHorario: true,
      variantes: [{ id: '25', nombre: '2,5 litros', precio: 20 }, { id: '3', nombre: '3 litros', precio: 25 }] };
    const primera = (service as any).interpretarConMotorLocal('una fanta de 2,5 litros', [], [fanta]);
    const segunda = (service as any).interpretarConMotorLocal('una fanta de 3 litros', primera.comandaActualizada, [fanta]);
    expect(segunda.comandaActualizada).toHaveLength(2);
    expect(segunda.totalEstimado).toBe(45);
  });
});
