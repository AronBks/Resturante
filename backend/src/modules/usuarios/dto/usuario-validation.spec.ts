import { ValidationPipe } from '@nestjs/common';
import { RolUsuario } from '@prisma/client';
import { CreateUsuarioDto } from './create-usuario.dto';
import { UpdateUsuarioDto } from './update-usuario.dto';

describe('Validación de usuarios', () => {
  const pipe = new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true });

  it('permite actualizar únicamente la contraseña', async () => {
    await expect(pipe.transform({ password: 'clave-segura' }, { type: 'body', metatype: UpdateUsuarioDto })).resolves.toMatchObject({ password: 'clave-segura' });
  });

  it('permite crear un usuario sin permisos explícitos', async () => {
    const usuario = { nombre: 'Persona Prueba', email: 'persona@example.com', password: 'clave-segura', rol: RolUsuario.MESERO };
    await expect(pipe.transform(usuario, { type: 'body', metatype: CreateUsuarioDto })).resolves.toMatchObject(usuario);
  });

  it('rechaza permisos que no sean un objeto', async () => {
    await expect(pipe.transform({ permisos: 'incorrecto' }, { type: 'body', metatype: UpdateUsuarioDto })).rejects.toThrow();
  });
});
