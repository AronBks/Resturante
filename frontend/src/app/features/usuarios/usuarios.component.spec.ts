import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { HttpClient } from '@angular/common/http';
import { of } from 'rxjs';
import { LUCIDE_ICONS, LucideIconProvider } from 'lucide-angular';
import { appIcons } from '../../app.config';
import { AuthService } from '../../core/services/auth.service';
import { MiembroEquipo, RolUsuario, UsuariosComponent } from './usuarios.component';

describe('Equipo de Trabajo', () => {
  let component: UsuariosComponent;
  let http: jasmine.SpyObj<HttpClient>;
  const persona: MiembroEquipo = { id: 'u1', nombre: 'María Rojas', email: 'maria@tukuypaj.com', rol: RolUsuario.MESERO, activo: true };

  beforeEach(() => {
    http = jasmine.createSpyObj<HttpClient>('HttpClient', ['get', 'patch', 'post', 'delete']);
    http.get.and.returnValue(of({ data: [persona, { ...persona, id: 'ia', email: 'ia@tukuypaj.com' }] }));
    http.patch.and.returnValue(of({ data: { ...persona, activo: false } }));
    TestBed.configureTestingModule({ imports: [UsuariosComponent], providers: [
      { provide: HttpClient, useValue: http },
      { provide: AuthService, useValue: { currentUserSignal: signal({ id: 'admin' }) } },
      { provide: LUCIDE_ICONS, multi: true, useValue: new LucideIconProvider(appIcons) },
    ] });
    component = TestBed.runInInjectionContext(() => new UsuariosComponent());
  });

  it('conserva cuentas reales y excluye solo la cuenta técnica de IA', () => {
    component.cargarUsuariosServidor();
    expect(component.miembros()).toEqual([persona]);
    expect(component.iniciales(persona.nombre)).toBe('MR');
  });

  it('presenta las acciones con nombres accesibles y no inventa contactos ni presencia', () => {
    const fixture = TestBed.createComponent(UsuariosComponent);
    fixture.detectChanges();
    const pantalla = fixture.nativeElement as HTMLElement;
    expect(pantalla.querySelector('[aria-label="Editar datos de María Rojas"]')).not.toBeNull();
    expect(pantalla.querySelector('[aria-label="Cambiar contraseña de María Rojas"]')).not.toBeNull();
    expect(pantalla.textContent).not.toContain('En turno ahora');
    expect(pantalla.textContent).not.toContain('+591');
  });

  it('suspende el acceso sin eliminar la cuenta', () => {
    component.abrirModalEliminar(persona);
    component.confirmarCambiarEstado();
    expect(http.patch).toHaveBeenCalledWith(jasmine.stringMatching(/\/usuarios\/u1\/toggle-active$/), {});
    expect(http.delete).not.toHaveBeenCalled();
  });

  it('edita solo los campos que el servidor admite', () => {
    component.abrirModalEditar(persona);
    component.guardarEdicionUsuario();
    expect(http.patch).toHaveBeenCalledWith(jasmine.stringMatching(/\/usuarios\/u1$/), { nombre: persona.nombre, email: persona.email, rol: persona.rol });
  });
});
