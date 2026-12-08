<script lang="ts" module>
  // Shared Boxes helpers; the Boxes list shows on the Boxes page. This file renders nothing.
  /** A box from `amp boxes list`, reduced by the server to known fields (no box exists yet to read its full shape). */
  export type Box = { id: string | null; name: string | null; namespace: string | null };
  export const boxName = (b: Box) => (b.namespace && b.name ? `${b.namespace}/${b.name}` : (b.name ?? b.id ?? 'Box'));
</script>
