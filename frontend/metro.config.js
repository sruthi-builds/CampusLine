const { getDefaultConfig } = require('expo/metro-config');

/** @type {import('expo/metro-config').MetroConfig} */
const config = getDefaultConfig(__dirname);

// Bundle Blender-authored binary glTF (.glb/.gltf), offline HDRI PMREM CubeUV maps (.cub), and original spatial audio (.mp3/.wav)
config.resolver.assetExts.push('glb', 'gltf', 'cub', 'mp3', 'wav');

module.exports = config;
