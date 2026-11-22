-- ==============================================================================
-- LOXER Local Database Schema (SQLite)
-- Fully compatible with Supabase PostgreSQL schema
-- ==============================================================================

PRAGMA foreign_keys = ON;

-- 1. Users Auth Table
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- 2. Users Metadata Table
CREATE TABLE IF NOT EXISTS users_meta (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('seeker', 'employer', 'admin', 'superadmin', 'freelancer')),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  is_banned INTEGER NOT NULL DEFAULT 0,
  FOREIGN KEY (id) REFERENCES users(id) ON DELETE CASCADE
);

-- 3. Seeker Profiles Table
CREATE TABLE IF NOT EXISTS seeker_profiles (
  id TEXT PRIMARY KEY,
  user_id TEXT UNIQUE,
  full_name TEXT NOT NULL DEFAULT '',
  photo_url TEXT NOT NULL DEFAULT '',
  domicile_city TEXT NOT NULL DEFAULT '',
  domicile_lat REAL,
  domicile_lng REAL,
  about TEXT NOT NULL DEFAULT '',
  phone TEXT NOT NULL DEFAULT '',
  expected_salary_min INTEGER NOT NULL DEFAULT 0,
  expected_salary_max INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

-- 4. Seeker Education Table
CREATE TABLE IF NOT EXISTS seeker_education (
  id TEXT PRIMARY KEY,
  seeker_id TEXT NOT NULL,
  school_name TEXT NOT NULL DEFAULT '',
  degree TEXT DEFAULT '',
  major TEXT DEFAULT '',
  start_year INTEGER,
  end_year INTEGER,
  is_current INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (seeker_id) REFERENCES seeker_profiles(id) ON DELETE CASCADE
);

-- 5. Seeker Experience Table
CREATE TABLE IF NOT EXISTS seeker_experience (
  id TEXT PRIMARY KEY,
  seeker_id TEXT NOT NULL,
  company_name TEXT NOT NULL DEFAULT '',
  position TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '',
  start_date TEXT DEFAULT '',
  end_date TEXT DEFAULT '',
  is_current INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (seeker_id) REFERENCES seeker_profiles(id) ON DELETE CASCADE
);

-- 6. Seeker Skills Table
CREATE TABLE IF NOT EXISTS seeker_skills (
  id TEXT PRIMARY KEY,
  seeker_id TEXT NOT NULL,
  skill_name TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (seeker_id) REFERENCES seeker_profiles(id) ON DELETE CASCADE
);

-- 7. Companies Table
CREATE TABLE IF NOT EXISTS companies (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  name TEXT NOT NULL DEFAULT '',
  industry TEXT NOT NULL DEFAULT '',
  city TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '',
  website TEXT NOT NULL DEFAULT '',
  employee_count TEXT NOT NULL DEFAULT '',
  logo_url TEXT NOT NULL DEFAULT '',
  verified INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

-- 8. Company Members Table
CREATE TABLE IF NOT EXISTS company_members (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'member',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

-- 9. Job Listings Table
CREATE TABLE IF NOT EXISTS job_listings (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL,
  title TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT '',
  location_city TEXT NOT NULL DEFAULT '',
  job_type TEXT NOT NULL DEFAULT 'full-time',
  salary_min INTEGER NOT NULL DEFAULT 0,
  salary_max INTEGER NOT NULL DEFAULT 0,
  description TEXT NOT NULL DEFAULT '',
  requirements TEXT NOT NULL DEFAULT '',
  quota INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('draft', 'active', 'closed')),
  expires_at TEXT,
  benefits TEXT,
  application_url TEXT,
  poster_url TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE
);

-- 10. Applications Table
CREATE TABLE IF NOT EXISTS applications (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL,
  seeker_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'applied' CHECK (status IN ('applied', 'reviewed', 'shortlisted', 'interview_scheduled', 'hired', 'rejected', 'expired')),
  applied_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (job_id) REFERENCES job_listings(id) ON DELETE CASCADE,
  FOREIGN KEY (seeker_id) REFERENCES seeker_profiles(id) ON DELETE CASCADE,
  UNIQUE(job_id, seeker_id)
);

-- 11. Interview Invitations Table
CREATE TABLE IF NOT EXISTS interview_invitations (
  id TEXT PRIMARY KEY,
  application_id TEXT NOT NULL,
  scheduled_at TEXT NOT NULL,
  location_or_link TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (application_id) REFERENCES applications(id) ON DELETE CASCADE
);

-- 12. Notifications Table
CREATE TABLE IF NOT EXISTS notifications (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  type TEXT NOT NULL DEFAULT 'general',
  title TEXT NOT NULL,
  message TEXT NOT NULL,
  is_read INTEGER NOT NULL DEFAULT 0,
  metadata TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

-- 13. Pages Table (CMS Puck Visual Editor)
CREATE TABLE IF NOT EXISTS pages (
  id TEXT PRIMARY KEY,
  slug TEXT UNIQUE NOT NULL,
  data TEXT NOT NULL,
  published_at TEXT,
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_by TEXT
);

-- 14. Audit Logs Table
CREATE TABLE IF NOT EXISTS audit_logs (
  id TEXT PRIMARY KEY,
  admin_id TEXT,
  admin_email TEXT,
  action TEXT NOT NULL,
  target_type TEXT NOT NULL,
  target_id TEXT DEFAULT '',
  detail TEXT DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- 15. Feature Flags Table
CREATE TABLE IF NOT EXISTS feature_flags (
  id TEXT PRIMARY KEY,
  key TEXT UNIQUE NOT NULL,
  label TEXT NOT NULL,
  description TEXT DEFAULT '',
  enabled INTEGER NOT NULL DEFAULT 0,
  rollout_pct INTEGER NOT NULL DEFAULT 100,
  updated_by TEXT,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- 16. Moderation Queue Table
CREATE TABLE IF NOT EXISTS moderation_queue (
  id TEXT PRIMARY KEY,
  entity_type TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  reason TEXT NOT NULL DEFAULT '',
  ai_score REAL,
  ai_flags TEXT DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'pending',
  risk_score INTEGER NOT NULL DEFAULT 0,
  flags TEXT DEFAULT '[]',
  reviewed_by TEXT,
  reviewed_at TEXT,
  notes TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- 17. Broadcast Campaigns Table
CREATE TABLE IF NOT EXISTS broadcast_campaigns (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  channel TEXT NOT NULL DEFAULT 'in_app',
  audience TEXT NOT NULL DEFAULT 'all',
  status TEXT NOT NULL DEFAULT 'draft',
  sent_count INTEGER NOT NULL DEFAULT 0,
  scheduled_at TEXT,
  sent_at TEXT,
  created_by TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- 18. IP Blocks Table
CREATE TABLE IF NOT EXISTS ip_blocks (
  id TEXT PRIMARY KEY,
  ip_address TEXT NOT NULL,
  reason TEXT NOT NULL,
  blocked_by TEXT,
  expires_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- 19. Admin Sessions Table
CREATE TABLE IF NOT EXISTS admin_sessions (
  id TEXT PRIMARY KEY,
  admin_id TEXT NOT NULL,
  impersonating TEXT,
  ip_address TEXT,
  user_agent TEXT,
  started_at TEXT NOT NULL DEFAULT (datetime('now')),
  last_active_at TEXT NOT NULL DEFAULT (datetime('now')),
  ended_at TEXT
);

-- 20. User Devices Registry Table
CREATE TABLE IF NOT EXISTS user_devices (
  id TEXT PRIMARY KEY,
  user_id TEXT,
  device_id TEXT NOT NULL,
  device_type TEXT NOT NULL DEFAULT 'unknown',
  ui_profile TEXT NOT NULL DEFAULT 'desktop-standard',
  device_brand TEXT,
  device_model TEXT,
  os_name TEXT,
  os_version TEXT,
  browser_name TEXT,
  browser_version TEXT,
  platform TEXT,
  architecture TEXT,
  screen_width INTEGER,
  screen_height INTEGER,
  viewport_width INTEGER,
  viewport_height INTEGER,
  pixel_ratio REAL,
  orientation TEXT,
  touch INTEGER NOT NULL DEFAULT 0,
  max_touch_points INTEGER DEFAULT 0,
  pointer_type TEXT,
  hover_supported INTEGER NOT NULL DEFAULT 1,
  pwa INTEGER NOT NULL DEFAULT 0,
  language TEXT,
  timezone TEXT,
  first_ip TEXT,
  last_ip TEXT,
  first_seen_at TEXT NOT NULL DEFAULT (datetime('now')),
  last_seen_at TEXT NOT NULL DEFAULT (datetime('now')),
  is_revoked INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

-- 21. User Preferences Table
CREATE TABLE IF NOT EXISTS user_preferences (
  id TEXT PRIMARY KEY,
  user_id TEXT UNIQUE NOT NULL,
  theme TEXT NOT NULL DEFAULT 'system',
  language TEXT NOT NULL DEFAULT 'id',
  font_scale REAL NOT NULL DEFAULT 1.0,
  sidebar_state TEXT NOT NULL DEFAULT 'expanded',
  navigation_mode TEXT NOT NULL DEFAULT 'standard',
  density TEXT NOT NULL DEFAULT 'normal',
  preferred_ui_profile TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

-- 22. User Activity Logs Table
CREATE TABLE IF NOT EXISTS user_activity_logs (
  id TEXT PRIMARY KEY,
  user_id TEXT,
  device_id TEXT,
  session_id TEXT,
  event_type TEXT NOT NULL,
  route TEXT,
  ip_address TEXT,
  metadata TEXT DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

-- 22b. Web Traffic & Real-time Visitor Tracking Table (Guest & Registered Visitors)
CREATE TABLE IF NOT EXISTS web_traffic_logs (
  id TEXT PRIMARY KEY,
  visitor_id TEXT NOT NULL,
  session_id TEXT NOT NULL,
  user_id TEXT,
  user_email TEXT,
  user_role TEXT DEFAULT 'guest',
  path TEXT NOT NULL,
  page_title TEXT,
  referrer TEXT,
  device_type TEXT,
  browser TEXT,
  os TEXT,
  screen_res TEXT,
  ip_address TEXT,
  city TEXT,
  duration_seconds INTEGER DEFAULT 0,
  metadata TEXT DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_traffic_visitor_id ON web_traffic_logs(visitor_id);
CREATE INDEX IF NOT EXISTS idx_traffic_session_id ON web_traffic_logs(session_id);
CREATE INDEX IF NOT EXISTS idx_traffic_user_id ON web_traffic_logs(user_id);
CREATE INDEX IF NOT EXISTS idx_traffic_created_at ON web_traffic_logs(created_at);
CREATE INDEX IF NOT EXISTS idx_traffic_path ON web_traffic_logs(path);

-- 23. Analytics Snapshots Table (God Mode Analytics)
CREATE TABLE IF NOT EXISTS analytics_snapshots (
  id TEXT PRIMARY KEY,
  snapshot_date TEXT UNIQUE NOT NULL DEFAULT (date('now')),
  total_users INTEGER NOT NULL DEFAULT 0,
  new_users INTEGER NOT NULL DEFAULT 0,
  active_users INTEGER NOT NULL DEFAULT 0,
  total_jobs INTEGER NOT NULL DEFAULT 0,
  new_jobs INTEGER NOT NULL DEFAULT 0,
  total_apps INTEGER NOT NULL DEFAULT 0,
  new_apps INTEGER NOT NULL DEFAULT 0,
  conversion_rate REAL NOT NULL DEFAULT 0,
  avg_time_to_hire REAL NOT NULL DEFAULT 0,
  platform_score INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- 24. Talent Marketplace Posts (Pencari Kerja & Jasa)
CREATE TABLE IF NOT EXISTS talent_marketplace_posts (
  id TEXT PRIMARY KEY,
  seeker_id TEXT NOT NULL,
  user_id TEXT,
  headline TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT '',
  bio TEXT NOT NULL DEFAULT '',
  bio_summary TEXT NOT NULL DEFAULT '',
  skills TEXT NOT NULL DEFAULT '[]',
  experience_years INTEGER NOT NULL DEFAULT 0,
  availability TEXT NOT NULL DEFAULT 'fulltime',
  availability_status TEXT NOT NULL DEFAULT 'available' CHECK (availability_status IN ('available', 'busy', 'not_looking')),
  work_types TEXT NOT NULL DEFAULT '["full-time"]',
  expected_salary INTEGER NOT NULL DEFAULT 0,
  rate_type TEXT NOT NULL DEFAULT 'monthly' CHECK (rate_type IN ('monthly', 'hourly', 'project')),
  domicile_city TEXT NOT NULL DEFAULT '',
  whatsapp_number TEXT NOT NULL DEFAULT '',
  portfolio_url TEXT NOT NULL DEFAULT '',
  resume_url TEXT NOT NULL DEFAULT '',
  badge TEXT NOT NULL DEFAULT 'SIAP KERJA',
  photo_url TEXT NOT NULL DEFAULT '',
  views_count INTEGER NOT NULL DEFAULT 0,
  is_published INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (seeker_id) REFERENCES seeker_profiles(id) ON DELETE CASCADE,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

-- 25. Direct Job Offers Table (Penawaran Pekerjaan Langsung dari Perusahaan ke Seeker)
CREATE TABLE IF NOT EXISTS direct_job_offers (
  id TEXT PRIMARY KEY,
  post_id TEXT NOT NULL,
  seeker_id TEXT NOT NULL,
  employer_id TEXT NOT NULL,
  company_id TEXT NOT NULL,
  job_id TEXT,
  position_title TEXT NOT NULL,
  offered_salary INTEGER NOT NULL DEFAULT 0,
  message TEXT NOT NULL,
  whatsapp_contact TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'declined')),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (post_id) REFERENCES talent_marketplace_posts(id) ON DELETE CASCADE,
  FOREIGN KEY (seeker_id) REFERENCES seeker_profiles(id) ON DELETE CASCADE,
  FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE
);

-- Indices for Fast Queries
CREATE INDEX IF NOT EXISTS idx_users_email ON users(email);
CREATE INDEX IF NOT EXISTS idx_users_meta_role ON users_meta(role);
CREATE INDEX IF NOT EXISTS idx_seeker_user_id ON seeker_profiles(user_id);
CREATE INDEX IF NOT EXISTS idx_companies_user_id ON companies(user_id);
CREATE INDEX IF NOT EXISTS idx_job_listings_company ON job_listings(company_id);
CREATE INDEX IF NOT EXISTS idx_job_listings_status ON job_listings(status);
CREATE INDEX IF NOT EXISTS idx_job_listings_title ON job_listings(title);
CREATE INDEX IF NOT EXISTS idx_job_listings_location ON job_listings(location_city);
CREATE INDEX IF NOT EXISTS idx_job_listings_category ON job_listings(category);
CREATE INDEX IF NOT EXISTS idx_talent_posts_headline ON talent_marketplace_posts(headline);
CREATE INDEX IF NOT EXISTS idx_talent_posts_category ON talent_marketplace_posts(category);
CREATE INDEX IF NOT EXISTS idx_applications_job ON applications(job_id);
CREATE INDEX IF NOT EXISTS idx_applications_seeker ON applications(seeker_id);
CREATE INDEX IF NOT EXISTS idx_applications_status ON applications(status);
CREATE INDEX IF NOT EXISTS idx_notifications_user ON notifications(user_id, is_read);
CREATE INDEX IF NOT EXISTS idx_pages_slug ON pages(slug);
CREATE INDEX IF NOT EXISTS idx_user_devices_device_id ON user_devices(device_id);
CREATE INDEX IF NOT EXISTS idx_user_devices_user_id ON user_devices(user_id);
CREATE INDEX IF NOT EXISTS idx_user_devices_last_seen ON user_devices(last_seen_at);
CREATE INDEX IF NOT EXISTS idx_user_devices_type ON user_devices(device_type);
CREATE INDEX IF NOT EXISTS idx_user_activity_user_id ON user_activity_logs(user_id);
CREATE INDEX IF NOT EXISTS idx_user_activity_device_id ON user_activity_logs(device_id);
CREATE INDEX IF NOT EXISTS idx_user_activity_event_type ON user_activity_logs(event_type);
CREATE INDEX IF NOT EXISTS idx_user_activity_created_at ON user_activity_logs(created_at);
CREATE INDEX IF NOT EXISTS idx_analytics_snapshots_date ON analytics_snapshots(snapshot_date);
CREATE INDEX IF NOT EXISTS idx_talent_posts_seeker ON talent_marketplace_posts(seeker_id);
CREATE INDEX IF NOT EXISTS idx_talent_posts_category ON talent_marketplace_posts(category);
CREATE INDEX IF NOT EXISTS idx_talent_posts_published ON talent_marketplace_posts(is_published);
CREATE INDEX IF NOT EXISTS idx_direct_offers_seeker ON direct_job_offers(seeker_id);
CREATE INDEX IF NOT EXISTS idx_direct_offers_employer ON direct_job_offers(employer_id);

-- 26. Facebook Scraped Posts History
CREATE TABLE IF NOT EXISTS fb_scraped_posts (
  id TEXT PRIMARY KEY,
  post_url TEXT UNIQUE,
  author_name TEXT,
  category TEXT,
  confidence_score INTEGER,
  raw_caption TEXT,
  image_paths TEXT,
  ai_payload TEXT,
  status TEXT DEFAULT 'processed',
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_fb_scraped_url ON fb_scraped_posts(post_url);
CREATE INDEX IF NOT EXISTS idx_fb_scraped_category ON fb_scraped_posts(category);

-- 27. Jasa Ads (Katalog Iklan Jasa)
CREATE TABLE IF NOT EXISTS jasa_ads (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  title TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'Lainnya',
  description TEXT NOT NULL DEFAULT '',
  price INTEGER NOT NULL DEFAULT 0,
  price_type TEXT NOT NULL DEFAULT 'fixed' CHECK (price_type IN ('fixed', 'nego', 'hourly')),
  city TEXT NOT NULL DEFAULT '',
  whatsapp TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'pending', 'rejected', 'suspended')),
  views_count INTEGER NOT NULL DEFAULT 0,
  rating REAL DEFAULT 0,
  review_count INTEGER DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_jasa_ads_status ON jasa_ads(status);
CREATE INDEX IF NOT EXISTS idx_jasa_ads_category ON jasa_ads(category);
CREATE INDEX IF NOT EXISTS idx_jasa_ads_user ON jasa_ads(user_id);

-- 28. Refresh Tokens Table (Rotation & Revocation)
CREATE TABLE IF NOT EXISTS refresh_tokens (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TEXT NOT NULL,
  revoked INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_refresh_tokens_user ON refresh_tokens(user_id);
CREATE INDEX IF NOT EXISTS idx_refresh_tokens_hash ON refresh_tokens(token_hash);

-- 29. Partner Applications
CREATE TABLE IF NOT EXISTS partner_applications (
  id TEXT PRIMARY KEY,
  business_name TEXT NOT NULL,
  suggested_slug TEXT NOT NULL,
  city TEXT NOT NULL,
  pic_phone TEXT NOT NULL,
  notes TEXT NOT NULL DEFAULT '',
  owner_user_id TEXT,
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','rejected')),
  reviewed_by TEXT,
  reviewed_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS partner_apps_status ON partner_applications(status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_partner_apps_slug ON partner_applications(suggested_slug);

-- 30. Applicant Documents Table (Private Storage on VPS)
CREATE TABLE IF NOT EXISTS applicant_documents (
  id TEXT PRIMARY KEY,
  applicant_user_id TEXT NOT NULL,
  document_type TEXT NOT NULL,
  original_filename TEXT NOT NULL,
  storage_key TEXT NOT NULL UNIQUE,
  mime_type TEXT NOT NULL,
  file_size INTEGER NOT NULL,
  checksum TEXT NOT NULL,
  version_number INTEGER NOT NULL DEFAULT 1,
  verification_status TEXT NOT NULL DEFAULT 'pending' CHECK(verification_status IN ('pending', 'under_review', 'approved', 'rejected')),
  uploaded_at TEXT NOT NULL DEFAULT (datetime('now')),
  reviewed_at TEXT,
  reviewed_by TEXT,
  rejection_reason TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  deleted_at TEXT,
  FOREIGN KEY (applicant_user_id) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY (reviewed_by) REFERENCES users(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS idx_app_docs_user ON applicant_documents(applicant_user_id);
CREATE INDEX IF NOT EXISTS idx_app_docs_status ON applicant_documents(verification_status);
CREATE INDEX IF NOT EXISTS idx_app_docs_type ON applicant_documents(document_type);
CREATE INDEX IF NOT EXISTS idx_app_docs_uploaded ON applicant_documents(uploaded_at);

-- 31. Document Verification History Table
CREATE TABLE IF NOT EXISTS document_verification_history (
  id TEXT PRIMARY KEY,
  applicant_document_id TEXT NOT NULL,
  document_version_number INTEGER NOT NULL DEFAULT 1,
  previous_status TEXT,
  new_status TEXT NOT NULL,
  action TEXT NOT NULL,
  reason TEXT,
  actor_user_id TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (applicant_document_id) REFERENCES applicant_documents(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_doc_hist_doc ON document_verification_history(applicant_document_id);

-- 32. Document Requirements Configuration
CREATE TABLE IF NOT EXISTS document_requirements (
  id TEXT PRIMARY KEY,
  job_id TEXT,
  document_type TEXT NOT NULL,
  title TEXT NOT NULL,
  description TEXT,
  is_required INTEGER NOT NULL DEFAULT 0,
  is_active INTEGER NOT NULL DEFAULT 1,
  allowed_file_types TEXT NOT NULL DEFAULT 'pdf,jpg,jpeg,png',
  maximum_file_size INTEGER NOT NULL DEFAULT 5242880,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_doc_req_type ON document_requirements(document_type);
CREATE INDEX IF NOT EXISTS idx_doc_req_job ON document_requirements(job_id);




