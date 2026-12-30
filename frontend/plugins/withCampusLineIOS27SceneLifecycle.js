const fs = require('fs');
const path = require('path');
const { withDangerousMod, withInfoPlist, withXcodeProject } = require('@expo/config-plugins');

const SCENE_DELEGATE_SWIFT = `internal import Expo

@objc(SceneDelegate)
class SceneDelegate: ExpoAppSceneDelegate {
  // Extension point for config plugins.
}
`;

const APP_DELEGATE_SWIFT = `internal import Expo
import React
import ReactAppDependencyProvider

@main
class AppDelegate: ExpoAppDelegate, ExpoReactNativeFactoryProvider {
  var window: UIWindow?

  var reactNativeDelegate: ExpoReactNativeFactoryDelegate?
  var reactNativeFactory: RCTReactNativeFactory?

  public override func application(
    _ application: UIApplication,
    didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil
  ) -> Bool {
    let delegate = ReactNativeDelegate()
    let factory = ExpoReactNativeFactory(delegate: delegate)
    delegate.dependencyProvider = RCTAppDependencyProvider()

    reactNativeDelegate = delegate
    reactNativeFactory = factory

    // The window is created and React Native is started by \`SceneDelegate\` under the
    // scene-based life cycle (required by the iOS 27 SDK).
    return super.application(application, didFinishLaunchingWithOptions: launchOptions)
  }
}

class ReactNativeDelegate: ExpoReactNativeFactoryDelegate {
  // Extension point for config-plugins

  override func sourceURL(for bridge: RCTBridge) -> URL? {
    // needed to return the correct URL for expo-dev-client.
    bridge.bundleURL ?? bundleURL()
  }

  override func bundleURL() -> URL? {
#if DEBUG
    return RCTBundleURLProvider.sharedSettings().jsBundleURL(forBundleRoot: ".expo/.virtual-metro-entry")
#else
    return Bundle.main.url(forResource: "main", withExtension: "jsbundle")
#endif
  }
}
`;

/**
 * Reproducible Expo Config Plugin preserving CampusLine's iOS 27 Scene Lifecycle
 * (SceneDelegate + AppDelegate ExpoReactNativeFactoryProvider + UIApplicationSceneManifest),
 * Bonjour local-network discovery (_expo._tcp) for Expo Dev Client, and motion/camera permissions.
 */
function withCampusLineIOS27SceneLifecycle(config) {
  // 1. Info.plist: Scene Manifest, Bonjour (_expo._tcp), Local Network, Motion, Camera
  config = withInfoPlist(config, (mod) => {
    const plist = mod.modResults;
    plist.UIApplicationSceneManifest = {
      UIApplicationSupportsMultipleScenes: false,
      UISceneConfigurations: {
        UIWindowSceneSessionRoleApplication: [
          {
            UISceneConfigurationName: 'Default Configuration',
            UISceneDelegateClassName: '$(PRODUCT_MODULE_NAME).SceneDelegate',
          },
        ],
      },
    };

    const existingBonjour = Array.isArray(plist.NSBonjourServices) ? plist.NSBonjourServices : [];
    const bonjourSet = new Set([...existingBonjour, '_expo._tcp', '_bonjour._tcp', '_lnp._tcp']);
    plist.NSBonjourServices = Array.from(bonjourSet);

    if (!plist.NSLocalNetworkUsageDescription) {
      plist.NSLocalNetworkUsageDescription =
        'CampusLine uses your local network to connect to the Expo Dev Client bundler and local campus development server.';
    }
    if (!plist.NSMotionUsageDescription) {
      plist.NSMotionUsageDescription =
        'CampusLine uses motion sensors for subtle 3D scene parallax and holographic Wallet pass reflections.';
    }
    if (!plist.NSCameraUsageDescription) {
      plist.NSCameraUsageDescription =
        'CampusLine uses your camera for live college ID verification, liveness selfie checks, and event QR ticket scanning.';
    }
    return mod;
  });

  // 2. Write reproducible AppDelegate.swift & SceneDelegate.swift on prebuild
  config = withDangerousMod(config, [
    'ios',
    async (mod) => {
      const appName = mod.modRequest.projectName || 'CampusLine';
      const iosAppDir = path.join(mod.modRequest.platformProjectRoot, appName);
      if (fs.existsSync(iosAppDir)) {
        fs.writeFileSync(path.join(iosAppDir, 'SceneDelegate.swift'), SCENE_DELEGATE_SWIFT, 'utf8');
        fs.writeFileSync(path.join(iosAppDir, 'AppDelegate.swift'), APP_DELEGATE_SWIFT, 'utf8');
      }
      return mod;
    },
  ]);

  // 3. Ensure SceneDelegate.swift is registered in Xcode project compile sources
  config = withXcodeProject(config, (mod) => {
    const project = mod.modResults;
    const appName = mod.modRequest.projectName || 'CampusLine';
    const relPath = `${appName}/SceneDelegate.swift`;
    if (!project.hasFile(relPath)) {
      const groupKey = project.findPBXGroupKey({ name: appName });
      if (groupKey) {
        project.addSourceFile(relPath, { target: project.getFirstTarget().uuid }, groupKey);
      }
    }
    return mod;
  });

  return config;
}

module.exports = withCampusLineIOS27SceneLifecycle;
