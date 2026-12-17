import {
  Component,
  Input,
  Output,
  EventEmitter,
  ViewEncapsulation,
} from '@angular/core';
import { CommonModule } from '@angular/common';

export interface DatosRecibo {
  transaccionId: string;
  nroRecibo: string;
  fecha: string;
  mesa: { numero: string };
  mesero: { nombre: string };
  cajero: { nombre: string };
  cajeroEsResponsableTurno?: boolean;
  canalOrigen?: string;
  items: {
    nombre: string;
    cantidad: number;
    precioUnitario: number;
    subtotal: number;
    notas?: string;
  }[];
  subtotal: number;
  total: number;
  metodoPago: string;
  montoRecibido: number;
  cambio: number;
  nit?: string | null;
  razonSocial?: string | null;
}

import { LucideAngularModule } from 'lucide-angular';

@Component({
  selector: 'app-comprobante',
  standalone: true,
  imports: [CommonModule, LucideAngularModule],
  templateUrl: './comprobante.component.html',
  styleUrls: ['./comprobante.component.scss'],
  encapsulation: ViewEncapsulation.None,
})
export class ComprobanteComponent {
  @Input() isOpen = false;
  @Input() datos: DatosRecibo | null = null;
  @Output() close = new EventEmitter<void>();

  get fechaFormateada(): string {
    if (!this.datos?.fecha) return '';
    const d = new Date(this.datos.fecha);
    return d.toLocaleDateString('es-BO', {
      timeZone: 'America/La_Paz',
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
    });
  }

  get horaFormateada(): string {
    if (!this.datos?.fecha) return '';
    const d = new Date(this.datos.fecha);
    return d.toLocaleTimeString('es-BO', {
      timeZone: 'America/La_Paz',
      hour: '2-digit',
      minute: '2-digit',
    });
  }

  get metodoPagoLabel(): string {
    switch (this.datos?.metodoPago) {
      case 'EFECTIVO': return 'Efectivo';
      case 'TARJETA': return 'Tarjeta';
      case 'QR': return 'Transferencia QR';
      default: return this.datos?.metodoPago || '';
    }
  }

  imprimirRecibo() {
    window.print();
  }

  cerrar() {
    this.close.emit();
  }

}
