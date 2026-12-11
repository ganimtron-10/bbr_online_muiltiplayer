;; Planar yaw from VuCarChassis::applySteering with the browser's left-positive input axis.
(func (export "steeringYawRate")
  (param $speed f32) (param $input f32) (param $grounded i32)
  (param $lowSpeed f32) (param $highSpeed f32) (param $lowRate f32)
  (param $highRate f32) (param $airRate f32) (param $factor f32) (param $error f32) (result f32)
  (local $t f32) (local $rate f32)
  (if (local.get $grounded)
    (then
      (local.set $t (f32.div
        (f32.sub (f32.mul (f32.abs (local.get $speed)) (f32.const 2.23693633)) (local.get $lowSpeed))
        (f32.sub (local.get $highSpeed) (local.get $lowSpeed))))
      (local.set $t (f32.max (f32.const 0) (f32.min (f32.const 1) (local.get $t))))
      (local.set $rate (f32.add (f32.mul (local.get $highRate) (local.get $t))
        (f32.mul (local.get $lowRate) (f32.sub (f32.const 1) (local.get $t))))))
    (else (local.set $rate (local.get $airRate))))
  (f32.mul (f32.mul (f32.mul (local.get $rate) (f32.const 0.01745329238474369)) (local.get $factor))
    (f32.add (f32.copysign (f32.mul (local.get $input) (local.get $input)) (local.get $input))
             (local.get $error))))
