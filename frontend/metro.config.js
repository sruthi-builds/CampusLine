const { getDefaultConfig } = require('expo/metro-config');

/** @type {import('expo/metro-config').MetroConfig} */
const config = getDefaultConfig(__dirname);

// Bundle Blender-authored binary glTF (.glb/.gltf) and offline-generated HDRI PMREM CubeUV maps (.cub)
config.resolver.assetExts.push('glb', 'gltf', 'cub');

module.exports = config;
