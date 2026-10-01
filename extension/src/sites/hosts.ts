/** Host names of the sites with their own adapter; every other site gets the generic one. Keep in step with the manifest's matches. */
export const HOSTS = {
  prime: /(^|\.)(primevideo\.com|amazon\.(com|co\.uk|de|nl|fr|it|es|ca|com\.au|co\.jp|in|com\.br|com\.mx|se|pl|com\.be))$/,
  netflix: /(^|\.)netflix\.com$/,
  disney: /(^|\.)disneyplus\.com$/,
  youtube: /(^|\.)(youtube\.com|youtube-nocookie\.com)$/,
};
