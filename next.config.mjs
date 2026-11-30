/** @type {import('next').NextConfig} */
const nextConfig = {
  experimental: {
    // ESM-only job queue: keep it out of the webpack bundle and load it from node_modules.
    serverComponentsExternalPackages: ["pg-boss"],
  },
  async redirects() {
    // Screening moved to /screen (Screen resumes); old links and bookmarks keep working.
    return [{ source: "/screenings/new", destination: "/screen", permanent: true }];
  },
  webpack: (config, { isServer }) => {
    if (isServer) {
      // @napi-rs/canvas ships a .node binary; webpack must not parse it as JS.
      config.externals.push("@napi-rs/canvas");
    }
    return config;
  },
};

export default nextConfig;
