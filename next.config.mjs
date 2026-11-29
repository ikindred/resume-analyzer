/** @type {import('next').NextConfig} */
const nextConfig = {
  experimental: {
    // ESM-only job queue: keep it out of the webpack bundle and load it from node_modules.
    serverComponentsExternalPackages: ["pg-boss"],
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
