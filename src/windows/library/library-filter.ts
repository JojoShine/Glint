export interface PinItemDto {
  id: string;
  filePath: string;
  width: number;
  height: number;
  createdAt: string;
  note: string;
}

export type ClipboardEntryDto = {
  id: string;
  sourceBundle?: string | null;
  createdAt: string;
  content:
    | { kind: 'text'; text: string }
    | { kind: 'image'; imagePath: string; width: number; height: number };
};

export function filterPinItems(items: readonly PinItemDto[], query: string): PinItemDto[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [...items];
  return items.filter(
    (item) =>
      item.note.toLowerCase().includes(needle) ||
      item.filePath.toLowerCase().includes(needle) ||
      item.createdAt.toLowerCase().includes(needle),
  );
}

export function filterClipboardEntries(
  entries: readonly ClipboardEntryDto[],
  query: string,
): ClipboardEntryDto[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [...entries];
  return entries.filter((entry) => {
    const bundleMatch = (entry.sourceBundle ?? '').toLowerCase().includes(needle);
    if (entry.content.kind === 'text') {
      return bundleMatch || entry.content.text.toLowerCase().includes(needle);
    }
    return (
      bundleMatch ||
      entry.content.imagePath.toLowerCase().includes(needle) ||
      '图片 image'.includes(needle)
    );
  });
}
