// palette.js — the shared, persistent 5-slot color palette.
//
// Every painted pixel across every feature/pose stores a SLOT INDEX
// (0..4), never a raw color. Editing a slot's hex recolors every pixel
// that references it, everywhere, instantly — because they all point
// at the same slot, not a copied value.
//
// Slot 255 (TRANSPARENT) is reserved and not part of the editable list.
//
// Public surface:
//   Palette.TRANSPARENT              -> the reserved "no pixel" index
//   Palette.getSlots()               -> [{id, hex, label}] (live array)
//   Palette.colorOf(slotIndex)       -> "#rrggbb" or null if transparent
//   Palette.setHex(id, hex)
//   Palette.setLabel(id, label)
//   Palette.addSlot(hex?)            -> returns new slot id, or null if full
//   Palette.removeSlot(id)           -> false if it's the last slot
//   Palette.indexOf(id)              -> array index for a slot id (stable while it exists)
//   Palette.onChange(fn)
//   Palette.save() / Palette.load()  (persisted with the rest via Store — see features.js)
//   Palette.serialize() / Palette.deserialize(data)

const Palette = (() => {
  const TRANSPARENT = 255;
  const MIN_SLOTS = 5; // floor, not a ceiling — add freely past this, but never shrink below it

  let slots = [
    { id: "s0", hex: "#2a201c", label: "" }, // ink/dark
    { id: "s1", hex: "#c99f82", label: "" }, // skin
    { id: "s2", hex: "#3a2a20", label: "" }, // hair
    { id: "s3", hex: "#f4f0ea", label: "" }, // white
    { id: "s4", hex: "#b56b63", label: "" }, // lip
  ];
  let nextN = 5;

  const listeners = [];
  const emit = () => listeners.forEach((fn) => fn(getSlots()));
  const onChange = (fn) => listeners.push(fn);

  function getSlots() { return slots.map((s) => ({ ...s, display: s.label || s.hex })); }
  function indexOf(id) { return slots.findIndex((s) => s.id === id); }
  function colorOf(slotIndex) {
    if (slotIndex === TRANSPARENT || slotIndex == null) return null;
    const s = slots[slotIndex];
    return s ? s.hex : null;
  }

  function setHex(id, hex) {
    const s = slots.find((x) => x.id === id);
    if (s) { s.hex = hex; emit(); }
  }
  function setLabel(id, label) {
    const s = slots.find((x) => x.id === id);
    if (s) { s.label = label; emit(); }
  }
  function addSlot(hex = "#888888") {
    const id = "s" + nextN++;
    slots.push({ id, hex, label: "" });
    emit();
    return id;
  }
  function removeSlot(id) {
    if (slots.length <= MIN_SLOTS) return false;
    slots = slots.filter((s) => s.id !== id);
    emit();
    return true;
  }

  function serialize() { return { slots: slots.map((s)=>({...s})), nextN }; }
  function deserialize(data) {
    if (!data || !data.slots) return;
    slots = data.slots.map((s) => ({ ...s }));
    nextN = data.nextN || slots.length;
    emit();
  }

  return { TRANSPARENT, MIN_SLOTS, getSlots, indexOf, colorOf, setHex, setLabel, addSlot, removeSlot, onChange, serialize, deserialize };
})();