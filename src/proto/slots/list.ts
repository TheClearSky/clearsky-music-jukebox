import { inOrder, type Slot } from './slot';

/** Every `*.slot.tsx` of the app. None is fine. */
export const SLOTS: readonly Slot[] = inOrder(Object.values(import.meta.glob<Slot>(['../../**/*.slot.tsx', '!../../__tests__/**'], { eager: true, import: 'default' })));
