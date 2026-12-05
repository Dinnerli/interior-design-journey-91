// One schema shared by the global datasets, the weekly Facebook-group and X collections, and the combined CSV.
export const COLUMNS = [
  'source', // "global", "facebook-group", "x", "reddit", "bluesky" (no longer collected) or "linkedin"
  'dataset', // Hugging Face dataset id, "brightdata:<dataset_id>", "x-api:v2", "reddit-api:v1", "reddit-feed:atom" or "bluesky-api:searchPosts"
  'post_id',
  'timestamp',
  'text',
  'category',
  'sentiment',
  'language',
  'has_link',
  'likes',
  'comments', // replies, for X posts
  'shares', // reposts plus quotes, for X posts
  'is_spam',
  'group_name', // Facebook group name, or "@handle" for X posts
  'group_category', // "sri-lanka" or "epfs" for groups; the profile's category for X posts
  'group_url', // Facebook group URL, or the X profile URL
  'post_url',
  'collected_at',
  // LinkedIn only: who posted, so a lead can be followed up. Empty for the other sources.
  'author_name',
  'author_headline', // current company and location from the public profile (LinkedIn does not show the headline publicly)
  'author_url',
  'region', // "sri-lanka" or "overseas"
];

export const PATHS = {
  groupsConfig: 'data/facebook-groups.json',
  xConfig: 'data/x-profiles.json',
  globalConfig: 'data/global-datasets.json',
  globalDir: 'public/data/global',
  groupsCsv: 'public/data/sl_facebook_groups.csv',
  xCsv: 'public/data/x_posts.csv',
  combinedCsv: 'public/data/combined_dataset.csv',
  summary: 'public/data/dataset-summary.json',
  status: 'public/data/pipeline-status.json',
  xStatus: 'public/data/x-pipeline-status.json',
  redditConfig: 'data/reddit-sources.json',
  redditCsv: 'public/data/reddit_posts.csv',
  redditStatus: 'public/data/reddit-pipeline-status.json',
  blueskyConfig: 'data/bluesky-sources.json',
  blueskyCsv: 'public/data/bluesky_posts.csv',
  blueskyStatus: 'public/data/bluesky-pipeline-status.json',
  linkedinConfig: 'data/linkedin-searches.json',
  linkedinCsv: 'public/data/linkedin_posts.csv',
  linkedinStatus: 'public/data/linkedin-pipeline-status.json',
};
