import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = process.cwd();

describe('PWA manifest, iOS meta tags, icons & audio-only constraints', () => {
  it('has a valid manifest.webmanifest configured for standalone mode with real PNG icons', () => {
    const manifestPath = path.join(ROOT, 'public/manifest.webmanifest');
    expect(fs.existsSync(manifestPath)).toBe(true);

    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    expect(manifest.display).toBe('standalone');
    expect(manifest.start_url).toBe('/');
    expect(manifest.scope).toBe('/');
    expect(typeof manifest.name).toBe('string');
    expect(manifest.name.length).toBeGreaterThan(0);
    expect(Array.isArray(manifest.icons)).toBe(true);
    expect(manifest.icons.length).toBeGreaterThanOrEqual(3);

    for (const icon of manifest.icons as Array<{ src: string; sizes: string; type: string }>) {
      const filePath = path.join(ROOT, 'public', icon.src);
      expect(fs.existsSync(filePath)).toBe(true);
      const buf = fs.readFileSync(filePath);
      // Verify PNG magic signature
      expect(buf.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
    }
  });

  it('includes required iPhone 17 / iOS Safari PWA tags in index.html', () => {
    const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
    expect(html).toContain('viewport-fit=cover');
    expect(html).toContain('apple-mobile-web-app-capable');
    expect(html).toContain('mobile-web-app-capable');
    expect(html).toContain('apple-touch-icon');
    expect(html).toContain('/manifest.webmanifest');
    expect(html).toContain('prefers-color-scheme: light');
    expect(html).toContain('prefers-color-scheme: dark');
  });

  it('contains zero <video>, AudioContext, or YouTube IFrame API usage in src/', () => {
    const srcFiles: string[] = [];
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (/\.(ts|tsx|js|jsx)$/.test(entry.name)) srcFiles.push(full);
      }
    };
    walk(path.join(ROOT, 'src'));

    for (const file of srcFiles) {
      const raw = fs.readFileSync(file, 'utf8');
      const content = raw
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/(^|[^:])\/\/.*$/gm, '$1');
      expect(content).not.toMatch(/<video\b/i);
      expect(content).not.toMatch(/\bnew\s+AudioContext\b/);
      expect(content).not.toMatch(/\bnew\s+webkitAudioContext\b/);
      expect(content).not.toMatch(/youtube\.com\/iframe_api/i);
      expect(content).not.toMatch(/new\s+YT\.Player\b/);
      expect(content).not.toMatch(/\bnew\s+Audio\s*\(/);
    }
  });
});
