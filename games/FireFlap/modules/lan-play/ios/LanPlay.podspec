Pod::Spec.new do |s|
  s.name           = 'LanPlay'
  s.version        = '1.0.0'
  s.summary        = 'FireFlap same-Wi-Fi multiplayer'
  s.description    = 'UDP socket and Bonjour discovery for FireFlap races'
  s.author         = ''
  s.homepage       = 'https://docs.expo.dev/modules/'
  s.platforms      = {
    :ios => '16.4',
    :tvos => '16.4'
  }
  s.source         = { git: '' }
  s.static_framework = true
  s.swift_version  = '5.9'

  s.dependency 'ExpoModulesCore'

  # Swift/Objective-C compatibility
  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
  }

  s.source_files = "**/*.{h,m,mm,swift,hpp,cpp}"
end
