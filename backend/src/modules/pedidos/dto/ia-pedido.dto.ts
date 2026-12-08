import {
  IsString,
  IsNotEmpty,
  IsArray,
  ValidateNested,
  IsInt,
  IsNumber,
  Min,
  IsOptional,
} from 'class-validator';
import { Type } from 'class-transformer';

// ── Solicitud de interpretación por IA ──
export class MensajeHistorialDto {
  @IsString()
  rol: 'usuario' | 'asistente';

  @IsString()
  texto: string;
}

export class ComandaPreviaItemDto {
  @IsString()
  @IsNotEmpty()
  platoId: string;

  @IsString()
  @IsOptional()
  varianteId?: string;

  @IsString()
  @IsNotEmpty()
  nombre: string;

  @IsNumber()
  @Min(1)
  cantidad: number;

  @IsNumber()
  @Min(0)
  precioUnitario: number;

  @IsString()
  @IsOptional()
  notas?: string;
}

export class InterpretarPedidoIaDto {
  @IsString()
  @IsNotEmpty()
  texto: string;

  @IsString()
  @IsNotEmpty()
  mesaNumero: string;

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => MensajeHistorialDto)
  @IsOptional()
  historial?: MensajeHistorialDto[];

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => ComandaPreviaItemDto)
  @IsOptional()
  comandaPrevia?: ComandaPreviaItemDto[];
}

// ── Item interpretado por la IA (devuelto al cliente) ──
export class ItemInterpretadoDto {
  @IsString()
  @IsNotEmpty()
  platoId: string;

  @IsString()
  @IsNotEmpty()
  nombre: string;

  @IsInt()
  @Min(1)
  cantidad: number;

  @IsString()
  @IsOptional()
  notas?: string;

  precioUnitario: number;
}

// ── Confirmación del pedido por el cliente ──
export class ConfirmarPedidoIaItemDto {
  @IsString()
  @IsNotEmpty()
  platoId: string;

  @IsString()
  @IsOptional()
  varianteId?: string;

  @IsInt()
  @Min(1)
  cantidad: number;

  @IsString()
  @IsOptional()
  notas?: string;
}

export class ConfirmarPedidoIaDto {
  @IsString()
  @IsNotEmpty()
  mesaNumero: string;

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => ConfirmarPedidoIaItemDto)
  items: ConfirmarPedidoIaItemDto[];

  @IsString()
  @IsOptional()
  canalOrigen?: 'MESERO_POS' | 'IA_DON_BETO' | 'CLIENTE_DIGITAL';

  @IsString()
  @IsOptional()
  notas?: string;
}
