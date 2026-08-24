import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  reactStrictMode: true,
  eslint: {
    ignoreDuringBuilds: true
  },
  allowedDevOrigins: [
    "localhost",
    "127.0.0.1",
    "0.0.0.0",
    "*.ngrok-free.app",
    "*.ngrok.app",
    "*.ngrok.io"
  ]
};

export default nextConfig;
