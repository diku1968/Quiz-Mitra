const CDN_MAP = {
  'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm': '@supabase/supabase-js',
  'https://cdn.jsdelivr.net/npm/xlsx@0.18.5/+esm': 'xlsx',
};

export async function resolve(specifier, context, nextResolve) {
  if (Object.prototype.hasOwnProperty.call(CDN_MAP, specifier)) {
    return nextResolve(CDN_MAP[specifier], context);
  }
  return nextResolve(specifier, context);
}
