/** The room of a list's rows on Monitoring: taller rows than a settings table, with the text off the frame. */
export const LIST_TABLE =
  '[--size-row:48px] [--size-control-md:44px] [&_td:first-child]:pl-4! [&_td:last-child]:pr-4! [&_th:first-child]:pl-4! [&_th:last-child]:pr-4!';

/**
 * On a wide screen a card stands at the right of a list, as wide as the card of the ring over it, and stays in view under the tabs
 * beside a long list. The card comes first in the document: on a narrow screen it is over the list.
 */
export const LIST_BESIDE_CARD = 'grid grid-cols-1 items-start gap-(--size-page-gutter) xl:grid-cols-[minmax(0,1fr)_19rem]';
export const CARD_BESIDE_LIST = 'xl:sticky xl:top-8 xl:order-last';
