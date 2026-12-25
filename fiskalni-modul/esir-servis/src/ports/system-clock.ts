import type { Clock } from '@e-most/fiskalno-jezgro';

export class SystemClock implements Clock {
  sad(): Date {
    return new Date();
  }
}
