# Test-only native helper for the issue #80 reproduction app. Not part of the library.
Pod::Spec.new do |s|
  s.name         = "LocationProbe"
  s.version      = "0.0.1"
  s.summary      = "Observes and simulates CLLocationManager authorization for the issue #80 repro"
  s.homepage     = "https://github.com/douglasjunior/react-native-get-location/issues/80"
  s.license      = "MIT"
  s.author       = "repro"
  s.platforms    = { :ios => "15.1" }
  s.source       = { :path => "." }
  s.source_files = "*.{h,m}"
  s.frameworks   = "CoreLocation"
  s.dependency "React-Core"
end
