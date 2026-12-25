import type { PipeTransform } from '@nestjs/common';
import type { z } from 'zod';

/** Telo se proverava šemom (zod); greška ide kroz SveGreskeFilter kao 422 validation_failed. */
export class ZodPipe<S extends z.ZodType> implements PipeTransform<unknown, z.output<S>> {
  constructor(private readonly sema: S) {}

  transform(vrednost: unknown): z.output<S> {
    return this.sema.parse(vrednost);
  }
}
